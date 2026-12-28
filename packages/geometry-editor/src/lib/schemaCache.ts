// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import hemieTables from '../../../../crates/vulcan-model-transform/src/hemie_tables.json';
import { getAjvInstance, ensureRootSchema, resetGeometrySchemaValidators } from './ajvCache';
import { atMostMessage, type Range } from './rangeMessage';
import { errorMessageFromUnknown, isRecord } from './jsonTypes';
import { asSchemaNode, isSchemaNode, type SchemaNode } from './schemaTypes';
import { resolveRefChain, resolveRefNode } from './schemaRefResolver';
import { flattenIfThenAllOfProperties } from './systemSchemaFlatten';
import { isForbiddenSchemaNode } from './schemaShape';
import { dereferenceSchemaNodeInRoot, sharedDereferencedNodeInRoot } from './subschemaCache';
import { targetSchemaMode, type GeometrySchemaMode, type GeometrySchemaPort } from '../../../geometry-editor-host/src/schemaPort';
import { excludedElementTypes, type UnsupportedChoice } from './unsupportedChoices';
import { missingFieldKindOf, type MissingFieldKind } from './schemaDescriptionOverrides';
import { enumOptionLabel } from './fieldPresentation';

export type GeometrySchemaAssetSource = Readonly<{
  loadText(mode: GeometrySchemaMode): Promise<string>;
}>;

let schemaAssetSource: GeometrySchemaAssetSource | null = null;
let schemaAssetGeneration = 0;
let schemaRevision = 0;
const schemaListeners = new Set<() => void>();
export const getGeometrySchemaRevision = (): number => schemaRevision;
export function subscribeGeometrySchema(listener: () => void): () => void {
  schemaListeners.add(listener);
  return () => { schemaListeners.delete(listener); };
}
function publishSchemaChange(): void {
  schemaRevision += 1;
  for (const listener of schemaListeners) listener();
}

const schemaArrivals = new Set<(arrive: () => void) => void>();
/** `run` wraps the moment a loaded schema comes into use: it calls `arrive`, and can read the model on each side of it. */
export function aroundGeometrySchemaArrival(run: (arrive: () => void) => void): () => void {
  schemaArrivals.add(run);
  return () => { schemaArrivals.delete(run); };
}
const arriveSchema = (use: () => void): void => {
  [...schemaArrivals].reduce<() => void>((inner, run) => () => run(inner), () => { use(); publishSchemaChange(); })();
};

/**
 * Registers the host-owned schema assets used by the canonical resolver.
 * Hosts choose where the assets live; parsing, caching, resolution and
 * property validation remain one public implementation.
 */
export function configureGeometrySchemaAssetSource(
  source: GeometrySchemaAssetSource,
): void {
  schemaAssetSource = source;
  schemaAssetGeneration += 1;
  __resetSchemaCacheForTests();
  __resetFHSSchemaCacheForTests();
  resetGeometrySchemaValidators();
  publishSchemaChange();
}

/** Clears configured assets and both caches. Intended only for isolated tests. */
export function resetGeometrySchemaAssetsForTests(): void {
  schemaAssetGeneration += 1;
  schemaAssetSource = null;
  __resetSchemaCacheForTests();
  __resetFHSSchemaCacheForTests();
}

async function loadSchemaText(mode: GeometrySchemaMode): Promise<string> {
  if (!schemaAssetSource) {
    throw new Error(
      'Geometry schema assets are not configured. Call configureGeometrySchemaAssetSource() before preload.',
    );
  }
  return schemaAssetSource.loadText(mode);
}

type PropertyValidator = ReturnType<ReturnType<typeof getAjvInstance>['compile']>;

let schemaText: string | null = null;
let schemaObj: SchemaNode | null = null;
/** In-flight load so concurrent callers await the same fetch (see preloadSchema). */
let preloadCoreSchemaPromise: Promise<void> | null = null;

// Cache compiled single-property validators to avoid ajv.compile() churn in hot paths.
// We key by the property schema object identity (WeakMap) and keep separate caches for core vs FHS roots.
// Note: WeakMaps can't be cleared, so we reassign on schema (re)load/reset.
let compiledPropValidatorCore: WeakMap<object, PropertyValidator> = new WeakMap();
let compiledPropValidatorFhs: WeakMap<object, PropertyValidator> = new WeakMap();
// Second level, by the property schema's text under the root's `$defs`: editor paths that
// dereference per render hand in a fresh copy of the same node, and each compile costs ~4 ms.
const compiledPropValidatorByText = new WeakMap<object, Map<string, PropertyValidator>>();

// Normalised System subtype nodes (see normalizeSystemSubtypeNode), keyed the same way and
// reassigned at every site that reassigns the compiled-validator caches above (both preloads,
// both `__set*ForTests`, both `__reset*ForTests`), so "every schema-derived cache is dropped on
// (re)load" holds by construction rather than by an argument about node identity.
let normalizedSystemSubtypeNodesCore: WeakMap<object, SchemaNode | null> = new WeakMap();
let normalizedSystemSubtypeNodesFhs: WeakMap<object, SchemaNode | null> = new WeakMap();

// Optional debug instrumentation (off by default).
// Enable in DevTools:
//   window.__VULCAN_SCHEMA_DEBUG__ = { enabled: true, logEvery: 200 }
type VulcanSchemaDebug = { enabled?: boolean; logEvery?: number };
const getSchemaDebug = (): VulcanSchemaDebug | null => {
  try {
    const dbg = (globalThis as typeof globalThis & { __VULCAN_SCHEMA_DEBUG__?: unknown }).__VULCAN_SCHEMA_DEBUG__;
    if (dbg && typeof dbg === 'object') {
      const candidate = dbg as VulcanSchemaDebug;
      if (candidate.enabled) return candidate;
    }
  } catch { /* swallow: best-effort */ }
  return null;
};
let dbgCalls = 0;
let dbgCompileCalls = 0;
let dbgCompileMs = 0;
const dbgSchemaId = new WeakMap<object, number>();
let dbgNextId = 1;
function getDbgId(obj: object): number {
  const existing = dbgSchemaId.get(obj);
  if (existing) return existing;
  const id = dbgNextId++;
  dbgSchemaId.set(obj, id);
  return id;
}

function schemaStringArray(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : [];
}

// FHS schema cache (separate from Core schema)
/** The last load of each schema failed (core, FHS); a successful load or a new asset source clears it. */
const schemaLoadFailures = { core: false, fhs: false };
/** Whether the selected schema's last load failed, so its editors say so instead of showing nothing. */
export function schemaLoadFailed(useFHSSchema: boolean): boolean {
  return schemaLoadFailures[useFHSSchema ? 'fhs' : 'core'];
}
let fhsSchemaText: string | null = null;
let fhsSchemaObj: SchemaNode | null = null;
let preloadFhsSchemaPromise: Promise<void> | null = null;

export async function preloadSchema(): Promise<void> {
  if (schemaObj) return;
  if (!preloadCoreSchemaPromise) {
    const generation = schemaAssetGeneration;
    preloadCoreSchemaPromise = loadSchemaText('core').then((txt) => {
        // A target change replaced this load; the caller joins the current one below.
        if (generation !== schemaAssetGeneration) return;
        const obj = asSchemaNode(JSON.parse(txt));
        if (!obj) {
          throw new Error('Core geometry schema root must be an object');
        }
        arriveSchema(() => {
          schemaText = txt;
          schemaObj = obj;
          // Schema-driven coercion caches depend on schema contents; invalidate after (re)load.
          try { strictestIntegerKeysCache.clear(); } catch { /* swallow: best-effort */ }
          // Reset schema-derived node caches for core schema
          compiledPropValidatorCore = new WeakMap();
          normalizedSystemSubtypeNodesCore = new WeakMap();
          schemaLoadFailures.core = false;
        });
      }).catch((e) => {
        if (generation !== schemaAssetGeneration) return;
        schemaText = null;
        schemaObj = null;
        console.error('[SchemaCache] Core schema load failed', e);
        schemaLoadFailures.core = true;
        publishSchemaChange();
        throw e;
      }).finally(() => {
      if (generation === schemaAssetGeneration) preloadCoreSchemaPromise = null;
    });
  }
  // Still empty afterwards only when a target change superseded that load.
  return preloadCoreSchemaPromise.then(() => (schemaObj ? undefined : preloadSchema()));
}

function getSchemaText(): string | null { return schemaText; }
export function getSchemaObject(): SchemaNode | null { return schemaObj; }
export function getSchemaObjectForMode(useFHSSchema: boolean): SchemaNode | null {
  return useFHSSchema ? getFHSSchemaObject() : getSchemaObject();
}

/** The root `Appliances` schema with its `$ref` followed. */
function rootAppliancesSchema(root: unknown): SchemaNode | undefined {
  const appliances = isRecord(root) && isRecord(root.properties) ? root.properties.Appliances : undefined;
  return isRecord(appliances) ? dereferenceSchemaNodeInRoot(appliances, root) as SchemaNode : undefined;
}

/**
 * Returns appliance keys from the active root schema: `Appliances.patternProperties`, or else its
 * named properties that are appliances (not TRUE or FALSE presence fields).
 * Example schema pattern key:
 *   "Clothes_washing|Clothes_drying|Dishwasher|Fridge|..."
 */
export function getApplianceKeysForMode(useFHSSchema: boolean): string[] {
  const appliances = rootAppliancesSchema(getSchemaObjectForMode(useFHSSchema));
  const patternProps = appliances?.patternProperties;
  if (!patternProps) {
    return Object.entries(appliances?.properties ?? {})
      .flatMap(([key, property]) => (isRecord(property) && property.type === 'boolean' ? [] : [key]));
  }

  const keys = new Set<string>();
  for (const patternKey of Object.keys(patternProps)) {
    // FHS a9 anchors the same literal alternatives as ^(key|key)$.
    const alternatives = patternKey.replace(/^\^\((.*)\)\$$/, '$1');
    for (const token of alternatives.split('|')) {
      const trimmed = token.trim();
      if (trimmed.length > 0) keys.add(trimmed);
    }
  }
  return [...keys];
}

/** Whether the target's schema has the appliance state its energy supply. */
export function applianceRequiresEnergySupply(root: unknown, applianceKey: string): boolean {
  const entry = rootAppliancesSchema(root)?.properties?.[applianceKey];
  return isRecord(entry) && Array.isArray(entry.required) && entry.required.includes('EnergySupply');
}

/** Whether the target's schema requires a top-level input (`HotWaterSource`). */
export function schemaRequiresRootInput(root: unknown, key: string): boolean {
  const required = isRecord(root) ? root.required : undefined;
  return Array.isArray(required) && required.includes(key);
}

/**
 * Whether the target's schema requires an input on every zone (`Lighting`): a zone map's entry
 * requires it, in the Zone section itself or in one of its forms (HEM:EPC's zones or building parts).
 */
export function schemaRequiresZoneInput(root: unknown, key: string): boolean {
  const zone = isRecord(root) && isRecord(root.properties) ? root.properties.Zone : undefined;
  if (!isRecord(zone)) return false;
  const section = dereferenceSchemaNodeInRoot(zone, root) as SchemaNode;
  const forms = [section, ...(Array.isArray(section.anyOf) ? section.anyOf : [])];
  return forms.some((form) => {
    const entry = isRecord(form) ? (dereferenceSchemaNodeInRoot(form, root) as SchemaNode).additionalProperties : undefined;
    const required = isRecord(entry) ? (dereferenceSchemaNodeInRoot(entry, root) as SchemaNode).required : undefined;
    return Array.isArray(required) && required.includes(key);
  });
}

/** Whether the target's schema requires a hot water tap: its HotWaterDemand form requires `Other` (HEM:EPC, FHS). */
export function schemaRequiresHotWaterTap(root: unknown): boolean {
  const demand = isRecord(root) && isRecord(root.properties) ? root.properties.HotWaterDemand : undefined;
  if (!isRecord(demand)) return false;
  const section = dereferenceSchemaNodeInRoot(demand, root) as SchemaNode;
  const forms = [section, ...(Array.isArray(section.anyOf) ? section.anyOf : [])];
  return forms.some((form) => {
    const required = isRecord(form) ? (dereferenceSchemaNodeInRoot(form, root) as SchemaNode).required : undefined;
    return Array.isArray(required) && required.includes('Other');
  });
}

/** Appliances the target's schema requires by name, each with its energy supply (HEM:EPC's oven and hob). */
export function requiredSuppliedApplianceKeys(root: unknown): string[] {
  const required = rootAppliancesSchema(root)?.required;
  return (Array.isArray(required) ? required : [])
    .filter((key): key is string => typeof key === 'string' && applianceRequiresEnergySupply(root, key));
}

/**
 * Resolved JSON Schema object for one HEM element type (and optional subtype), using the same
 * root as compliance-driven UI (`input_fhs` vs `input_core`).
 *
 * **Long-term direction (incremental):**
 * 1. **Single pipeline** — this delegates to {@link resolveElementSubschemaForProfile} on the active root
 *    (`getSchemaObjectForMode`), so mode switching does not re-implement `core` vs `fhs` branching.
 * 2. **Shared merge helpers** — repeated `allOf` / `if` / `then` merges live in small helpers next to the resolvers.
 * 3. **Optional adapter layer** — if drift remains costly, introduce a tiny internal IR (`properties`, `required`,
 *    optional `conditionals`) with one adapter per published input; keep public API stable.
 */
export function getElementSubschemaForMode(
  useFHSSchema: boolean,
  elementType: string,
  subtype?: string,
): SchemaNode | null {
  return resolveElementSubschemaForProfile(
    getSchemaObjectForMode(useFHSSchema),
    useFHSSchema ? 'fhs' : 'core',
    elementType,
    subtype,
  );
}

/**
 * Discriminator-style sub-keys used by `getSubschemaForElementType` / `getFHSSubschemaForElementType`
 * (e.g. ground `floor_type`, MV `vent_type`). Keeps call sites aligned with schema resolution.
 */
export function getSchemaSubtypeForElementData(
  elementType: string,
  elementData: Record<string, unknown> | null | undefined,
): string | undefined {
  if (!elementData || typeof elementData !== 'object') return undefined;
  const s = (k: string) => {
    const v = elementData[k];
    return typeof v === 'string' && v.length > 0 ? v : undefined;
  };
  switch (elementType) {
    case 'BuildingElementGround':
      return s('floor_type');
    case 'MechanicalVentilation':
      return s('vent_type');
    case 'WetEmitter':
      return s('subcategory');
    case 'Appliance':
      return s('appliancekey');
    case 'HotWaterDemand':
      return s('subcategory');
    case 'WindowShading':
      return s('shading_type');
    case 'ContextShading':
      return s('shading_type');
    case 'System':
      return s('subcategory');
    case 'BuildingElementAdjacentUnconditionedSpace_Simple':
      // Next to an unconditioned zone: the zone element form, which names the zone and has no resistance.
      return (elementData.extra_json as { ZoneUnconditioned?: unknown } | undefined)?.ZoneUnconditioned ? 'ZoneUnconditioned' : undefined;
    default:
      return undefined;
  }
}

/**
 * Simplified fabric Form view walks JSON pointers into `$defs` (e.g. ZoneFHS → BuildingElement).
 * Some call sites pass a root that only has `properties` and omits `$defs`, so pointer remap never runs
 * and legacy `#/$defs/BuildingElement` fails. Merge the preloaded core defs when missing.
 */
export function schemaRootForFabricEditor(root: unknown): unknown {
  if (!isSchemaNode(root)) return root;
  if (root.$defs && Object.keys(root.$defs).length > 0) return root;
  const cached = getSchemaObject();
  if (cached?.$defs && Object.keys(cached.$defs).length > 0) {
    return { ...root, $defs: cached.$defs };
  }
  return root;
}

// FHS schema loading and caching
export async function preloadFHSSchema(): Promise<void> {
  if (fhsSchemaObj) return;
  if (!preloadFhsSchemaPromise) {
    const generation = schemaAssetGeneration;
    preloadFhsSchemaPromise = loadSchemaText('fhs').then((txt) => {
        if (generation !== schemaAssetGeneration) return;
        const obj = asSchemaNode(JSON.parse(txt));
        if (!obj || (!obj.$defs && !obj.properties)) throw new Error('FHS geometry schema is missing properties and $defs');
        arriveSchema(() => {
          fhsSchemaText = txt;
          fhsSchemaObj = obj;
          strictestIntegerKeysCache.clear();
          compiledPropValidatorFhs = new WeakMap();
          normalizedSystemSubtypeNodesFhs = new WeakMap();
          schemaLoadFailures.fhs = false;
        });
      }).catch((e: unknown) => {
        if (generation !== schemaAssetGeneration) return;
        fhsSchemaText = null;
        fhsSchemaObj = null;
        console.error('[SchemaCache] FHS schema load failed:', errorMessageFromUnknown(e));
        schemaLoadFailures.fhs = true;
        publishSchemaChange();
        throw e;
      }).finally(() => { if (generation === schemaAssetGeneration) preloadFhsSchemaPromise = null; });
  }
  return preloadFhsSchemaPromise.then(() => (fhsSchemaObj ? undefined : preloadFHSSchema()));
}

function getFHSSchemaText(): string | null { return fhsSchemaText; }
export function getFHSSchemaObject(): SchemaNode | null { return fhsSchemaObj; }

function getCoreSchemaText(): string | null { return getSchemaText(); }
function getCoreSchemaObject(): SchemaNode | null { return getSchemaObject(); }

// Schema type definitions
export type SchemaType = 'input_core' | 'input_fhs';
export type ModeAwareSchemaType = SchemaType;

export function getDefaultInputSchemaType(useFHSSchema: boolean): ModeAwareSchemaType {
  return useFHSSchema ? 'input_fhs' : 'input_core';
}

// Get schema by type
export function getSchemaByType(type: SchemaType): { text: string | null; obj: SchemaNode | null } {
  switch (type) {
    case 'input_core':
      return { text: getCoreSchemaText(), obj: getCoreSchemaObject() };
    case 'input_fhs':
      return { text: getFHSSchemaText(), obj: getFHSSchemaObject() };
  }
}

// Preload all schemas
export async function preloadAllSchemas(): Promise<void> {
  await Promise.all([
    preloadSchema(),
    preloadFHSSchema(),
  ]);
}

// Test-only helpers for FHS schema
export function __setFHSSchemaObjectForTests(obj: SchemaNode | null): void {
  fhsSchemaObj = obj;
  try { strictestIntegerKeysCache.clear(); } catch { /* swallow: best-effort */ }
  compiledPropValidatorFhs = new WeakMap();
  normalizedSystemSubtypeNodesFhs = new WeakMap();
}
export function __resetFHSSchemaCacheForTests(): void {
  schemaLoadFailures.fhs = false;
  fhsSchemaText = null;
  fhsSchemaObj = null;
  preloadFhsSchemaPromise = null;
  try { strictestIntegerKeysCache.clear(); } catch { /* swallow: best-effort */ }
  compiledPropValidatorFhs = new WeakMap();
  normalizedSystemSubtypeNodesFhs = new WeakMap();
}

/**
 * In `input_fhs.schema.json`, `BuildingElementGround` adds floor-type-specific fields via
 * `then.allOf` with `if.properties.floor_type.const` or `if.anyOf[].properties.floor_type.const`.
 */
function fhsGroundNestedFloorTypeIfMatches(ifCond: SchemaNode | null | undefined, subtype: string): boolean {
  if (!ifCond) return false;
  const ft = ifCond.properties?.floor_type;
  if (ft?.const === subtype) return true;
  const anyOf = ifCond.anyOf;
  if (Array.isArray(anyOf)) {
    return anyOf.some((c) => c.properties?.floor_type?.const === subtype);
  }
  return false;
}

/** `BuildingElement` FHS `allOf` blocks match on `properties.type.const` or `anyOf[].properties.type.const`. */
function fhsBuildingElementAllOfTypeMatches(ifCond: SchemaNode | null | undefined, elementType: string): boolean {
  if (!ifCond) return false;
  if (ifCond.properties?.type?.const === elementType) return true;
  const anyOf = ifCond.anyOf;
  if (Array.isArray(anyOf)) {
    return anyOf.some((cond) => cond.properties?.type?.const === elementType);
  }
  return false;
}

/**
 * Merge `allOf` branches keyed by `if.properties.vent_type.const` into running props/required.
 * - `overwrite`: then.properties win on key collisions (FHS MV + core MV primary merge).
 * - `fillMissing`: only add keys not already present (core schema augmented from loaded FHS).
 */
function mergeMechanicalVentilationAllOfBySubtype(
  mergedProps: Record<string, SchemaNode>,
  mergedRequired: string[],
  allOf: SchemaNode[] | undefined | null,
  subtype: string | undefined,
  mode: 'overwrite' | 'fillMissing',
): void {
  if (!subtype || !Array.isArray(allOf)) return;
  try {
    for (const block of allOf) {
      const cond = block?.if?.properties?.vent_type?.const;
      if (cond && cond === subtype) {
        const thenProps = block?.then?.properties;
        const thenReq = block?.then?.required;
        if (thenProps) {
          if (mode === 'fillMissing') {
            for (const [key, value] of Object.entries(thenProps)) {
              if (!(key in mergedProps)) {
                mergedProps[key] = value;
              }
            }
          } else {
            Object.assign(mergedProps, thenProps);
          }
        }
        mergedRequired.push(...schemaStringArray(thenReq));
      }
      // FHS: `if: { anyOf: [ { properties: { vent_type: { const } } }, ... ] }` (e.g. SFP for Intermittent MEV)
      const anyConds = block?.if?.anyOf;
      if (Array.isArray(anyConds)) {
        const matches = anyConds.some(
          (c) => c.properties?.vent_type?.const === subtype,
        );
        if (matches) {
          const thenProps = block?.then?.properties;
          const thenReq = block?.then?.required;
          if (thenProps) {
            if (mode === 'fillMissing') {
              for (const [key, value] of Object.entries(thenProps)) {
                if (!(key in mergedProps)) {
                  mergedProps[key] = value;
                }
              }
            } else {
              Object.assign(mergedProps, thenProps);
            }
          }
          mergedRequired.push(...schemaStringArray(thenReq));
        }
      }
    }
  } catch {
    // keep base behavior
  }
}

/**
 * FHS: first `allOf` block is `if vent_type=MVHR` / `else` { oneOf: [ exhaust path alts ] } for all non-MVHR types.
 * Advanced Fields only sees `properties`; merge the first oneOf option (mid_height + orientation + pitch) so
 * users can author what schema validation requires for Intermittent / Decentralised / Centralised MEV.
 *
 * Required fields from the branch are intentionally NOT merged here — the schema's `oneOf` accepts
 * either Branch A (flat fields) or Branch B (`position_exhaust` object), and `getConditionalRequiredFieldsForMode`
 * evaluates which branch is satisfied. Pushing required here would force Branch A even if the user
 * authored Branch B.
 */
function mergeMechanicalVentilationNonMvhrPositionBranch(
  mergedProps: Record<string, SchemaNode>,
  allOf: SchemaNode[] | undefined | null,
  subtype: string | undefined,
): void {
  if (!subtype || subtype === 'MVHR' || !Array.isArray(allOf) || allOf.length === 0) return;
  const first = allOf[0];
  if (first?.if?.properties?.vent_type?.const !== 'MVHR') return;
  const oneOf = first?.else?.oneOf;
  if (!Array.isArray(oneOf) || !oneOf[0]?.properties) return;
  const firstBranch = oneOf[0];
  Object.assign(mergedProps, firstBranch.properties);
}

/** Nested `then.allOf` for FHS `BuildingElementGround` floor_type variants (e.g. Suspended_floor). */
function mergeFhsGroundNestedFloorTypeAllOf(
  mergedProps: Record<string, SchemaNode>,
  mergedRequired: string[],
  thenBlock: SchemaNode | null | undefined,
  floorSubtype: string | undefined,
): void {
  if (!floorSubtype || !thenBlock?.allOf || !Array.isArray(thenBlock.allOf)) return;
  for (const nb of thenBlock.allOf) {
    if (!fhsGroundNestedFloorTypeIfMatches(nb?.if, floorSubtype)) continue;
    const nThenProps = nb.then?.properties;
    const nThenReq = nb.then?.required;
    if (nThenProps) {
      Object.assign(mergedProps, nThenProps);
    }
    mergedRequired.push(...schemaStringArray(nThenReq));
  }
}

/**
 * FHS `BuildingElementPartyWall`: lining type and cavity R live under `then.allOf` branches keyed on
 * `party_wall_cavity_type`. Merge them into flat `properties` so Advanced Fields / fabric defaults UI can resolve `$ref`s.
 *
 * Required fields from these branches are intentionally NOT merged — they are conditional on the
 * cavity_type value and must be evaluated by `getConditionalRequiredFieldsForMode` instead.
 */
function mergeFhsPartyWallNestedAllOf(
  mergedProps: Record<string, SchemaNode>,
  thenBlock: SchemaNode | null | undefined,
): void {
  if (!thenBlock?.allOf || !Array.isArray(thenBlock.allOf)) return;
  for (const nb of thenBlock.allOf) {
    const nThenProps = nb?.then?.properties;
    if (nThenProps && typeof nThenProps === 'object') {
      Object.assign(mergedProps, nThenProps);
    }
  }
}

function mergeAllOfThenPropertiesByType(
  mergedProps: Record<string, SchemaNode>,
  mergedRequired: string[],
  allOf: SchemaNode[] | undefined | null,
  elementType: string,
): void {
  if (!Array.isArray(allOf)) return;
  for (const block of allOf) {
    if (!fhsBuildingElementAllOfTypeMatches(block?.if, elementType) || !block?.then) continue;
    const thenProps = block.then.properties;
    const thenReq = block.then.required;
    if (thenProps) {
      Object.assign(mergedProps, thenProps);
    }
    mergedRequired.push(...schemaStringArray(thenReq));
  }
}

/** Maps app element kinds to the section key / $defs name used in both published roots. */
const ELEMENT_TYPE_TO_SCHEMA_KEY: Record<string, string> = {
  'BuildingElementGround': 'BuildingElement',
  'BuildingElementOpaque': 'BuildingElement',
  'BuildingElementTransparent': 'BuildingElement',
  'BuildingElementAdjacentConditionedSpace': 'BuildingElement',
  'BuildingElementAdjacentUnconditionedSpace_Simple': 'BuildingElement',
  'BuildingElementPartyWall': 'BuildingElement',
  'ThermalBridgeLinear': 'ThermalBridgingDetails',
  'ThermalBridgePoint': 'ThermalBridgingDetails',
  'MechanicalVentilation': 'MechanicalVentilation',
  'WindowShading': 'WindowShading',
  'Lighting': 'Lighting',
  'MechanicalVentilationDuctwork': 'MechanicalVentilationDuctwork',
  'WaterPipework': 'WaterPipework',
  'WetEmitter': 'WetEmitter',
  'Appliance': 'Appliance',
  'HotWaterDemand': 'HotWaterDemand',
  'ContextShading': 'ContextShading',
  'Vents': 'Vents',
  'OnSiteGeneration': 'OnSiteGeneration',
  'ElectricBattery': 'ElectricBattery',
  'System': 'System',
};

function unwrapAdditionalProperties(node: unknown): SchemaNode | null {
  const schemaNode = asSchemaNode(node);
  if (!schemaNode) return null;
  return isSchemaNode(schemaNode.additionalProperties) ? schemaNode.additionalProperties : schemaNode;
}

/**
 * A section as an object schema: `$ref` followed, a map's value taken, and a union reduced to its
 * first object branch. Pydantic schemas (Core, HEM:EPC full input) write `X | None` and
 * `dict[str, X] | None` as `anyOf`.
 */
function sectionObjectSchema(root: SchemaNode, node: unknown): SchemaNode | null {
  let current = resolveRefChain(root, node);
  for (let depth = 0; current && !current.properties && depth < 8; depth += 1) {
    const branches: unknown[] = isSchemaNode(current.additionalProperties)
      ? [current.additionalProperties]
      : [...(Array.isArray(current.anyOf) ? current.anyOf : []), ...(Array.isArray(current.oneOf) ? current.oneOf : [])];
    let next: SchemaNode | null = null;
    for (const branch of branches) {
      next = resolveRefChain(root, branch);
      if (next && next.type !== 'null') break;
      next = null;
    }
    current = next;
  }
  return current?.properties ? current : null;
}

/** Core and HEM:EPC `InfiltrationVentilation`: the root section, else `$defs.InfiltrationVentilation`. */
function coreInfiltrationVentilationSchema(schema: SchemaNode): SchemaNode | null {
  return sectionObjectSchema(schema, schema.properties?.InfiltrationVentilation) ?? schema.$defs?.InfiltrationVentilation ?? null;
}

function getDefsZoneDef(schema: SchemaNode): SchemaNode | undefined {
  return schema?.$defs?.['Zone'] || schema?.$defs?.['ZoneFHS'];
}

function getFhsZoneDef(schema: SchemaNode): SchemaNode | undefined {
  return schema?.properties?.['Zone'] || getDefsZoneDef(schema);
}

function getFhsZoneSchema(schema: SchemaNode): SchemaNode | null {
  return unwrapAdditionalProperties(getFhsZoneDef(schema));
}

function getFhsZonePropertySchema(schema: SchemaNode, key: string): SchemaNode | null {
  const prop = getFhsZoneSchema(schema)?.properties?.[key];
  return unwrapAdditionalProperties(prop);
}

function getFhsRootPropertySchema(schema: SchemaNode, key: string): SchemaNode | null {
  const prop = schema?.properties?.[key];
  return unwrapAdditionalProperties(prop);
}

function getFhsInfiltrationVentilationPropertySchema(schema: SchemaNode, key: string): SchemaNode | null {
  const prop = schema?.properties?.['InfiltrationVentilation']?.properties?.[key];
  return unwrapAdditionalProperties(prop);
}

function resolveFhsBuildingElementBaseSchema(schema: SchemaNode): SchemaNode | null {
  return getFhsZonePropertySchema(schema, 'BuildingElement');
}

function resolveFhsMechanicalVentilationBaseSchema(schema: SchemaNode, schemaKey: string): SchemaNode | null {
  let baseSchema = getFhsInfiltrationVentilationPropertySchema(schema, 'MechanicalVentilation');
  if (!baseSchema) {
    baseSchema = getFhsRootPropertySchema(schema, 'MechanicalVentilation');
  }
  if (!baseSchema) {
    const fhsSchema = schema?.$defs?.['MechanicalVentilationFHS'];
    if (fhsSchema && fhsSchema.properties) {
      baseSchema = fhsSchema;
    } else {
      baseSchema = schema.$defs?.[schemaKey] ?? null;
    }
  }
  return baseSchema;
}

/**
 * FHS `MechanicalVentilationDuctwork` does not exist as a standalone schema node.
 * Ductwork fields are declared as `MechanicalVentilation` (MVHR branch) → `ductwork.items`.
 */
function extractFhsMvhrDuctworkItemSchema(schema: SchemaNode): SchemaNode | null {
  const mvBase = resolveFhsMechanicalVentilationBaseSchema(schema, 'MechanicalVentilation');
  const allOf = mvBase?.allOf;
  if (!Array.isArray(allOf)) return null;
  for (const block of allOf) {
    if (block?.if?.properties?.vent_type?.const !== 'MVHR') continue;
    const item = block?.then?.properties?.ductwork?.items;
    if (item && typeof item === 'object') return item;
  }
  return null;
}

/** FHS primary water pipework is nested under HotWaterSource storage-tank variants. */
function extractFhsPrimaryWaterPipeworkItemSchema(schema: SchemaNode): SchemaNode | null {
  const itemSchema = schema?.$defs?.Tank?.properties?.primary_pipework?.items
    ?? schema?.properties?.HotWaterSource?.properties?.['hw cylinder']?.properties?.primary_pipework?.items;
  if (!itemSchema || typeof itemSchema !== 'object') return null;
  return itemSchema;
}

function resolveFhsThermalBridgingBaseSchema(schema: SchemaNode, schemaKey: string): SchemaNode | null {
  const zoneSchema = getFhsZonePropertySchema(schema, 'ThermalBridging');
  if (zoneSchema) return zoneSchema;
  return schema.$defs?.[schemaKey] ?? null;
}

function resolveFhsElectricBatteryBaseSchema(schema: SchemaNode): SchemaNode | null {
  // FHS defines ElectricBattery under ElectricityFuelProperties and applies it via EnergySupply.
  const batterySchema = schema?.$defs?.['ElectricityFuelProperties']?.properties?.['ElectricBattery'];
  if (batterySchema && typeof batterySchema === 'object') {
    return unwrapAdditionalProperties(batterySchema);
  }
  return null;
}

function getCoreBuildingElementContainerSchema(schema: SchemaNode): SchemaNode | null {
  const zoneDef = getDefsZoneDef(schema);
  const buildingElementProp = zoneDef?.properties?.BuildingElement;
  return isSchemaNode(buildingElementProp?.additionalProperties)
    ? buildingElementProp.additionalProperties
    : null;
}

/**
 * HEM:EPC declares mechanical ventilation as three shapes, and a vent type takes exactly one:
 * MVHR is its own product shape; an intermittent fan or positive input ventilation has no
 * product shape; a continuous extract system takes the product shape. Null for a schema that
 * declares none of them (HEM Core and FHS), which keep their own handling.
 */
// The target estimates the design outdoor air flow rate when it is not stated.
const AIR_FLOW = 'design_outdoor_air_flow_rate';

function resolveEpcMechanicalVentilationVariant(schema: SchemaNode, subtype: string | undefined): SchemaNode | null {
  const defs = schema.$defs;
  const product = defs?.MechanicalVentilationWithoutHeatRecoveryProduct;
  const mvhr = defs?.MVHRProduct;
  const fan = defs?.MechanicalVentilationWithoutHeatRecovery;
  if (!subtype || !product || !mvhr || !fan) return null;
  // `vent_position` is read for a vent hosted in a wall, window or door (not a drawn MVHR terminal).
  const position = { $ref: '#/$defs/VentPosition', description: 'Where in its host element this ventilation system sits.' };
  if (subtype === 'MVHR') {
    // No form edits the ductwork descriptor object. An existing building takes the target default; a new build's converter does not build it yet (open converter item), so it stays out of the required list.
    const properties = { ...(mvhr.properties as Record<string, SchemaNode>) };
    delete properties.ductwork;
    return { type: 'object', properties, required: (mvhr.required ?? []).filter((key: string) => key !== 'ductwork' && key !== AIR_FLOW), $defs: defs };
  }
  if (subtype === 'Intermittent MEV' || subtype === 'Positive input ventilation') {
    const properties: Record<string, SchemaNode> = { ...fan.properties, vent_position: position };
    delete properties.vent_type;
    // The target fills the supply-air controls; a stopped fan's leakage is stated only for an intermittent one.
    delete properties.sup_air_flw_ctrl;
    delete properties.sup_air_temp_ctrl;
    const intermittent = subtype === 'Intermittent MEV';
    if (!intermittent) delete properties.leakage_when_stopped;
    return {
      type: 'object',
      properties,
      // An existing building's non-MVHR system requires its SFP.
      required: ['EnergySupply', 'SFP', ...(intermittent ? ['leakage_when_stopped'] : [])],
      $defs: defs,
    };
  }
  // The engine needs a decentralised fan's configuration and location, though its schema calls them optional; no other
  // type takes them. The converter reads the same table (`check_ventilation_inputs`).
  const { vent_type: decentralised, fields } = hemieTables.decentralised_fan;
  const properties: Record<string, SchemaNode> = { ...product.properties, vent_position: position };
  if (subtype !== decentralised) for (const field of fields) delete properties[field];
  const required = (product.required ?? []).filter((key: string) => key !== AIR_FLOW);
  return { type: 'object', properties, required: subtype === decentralised ? [...required, ...fields] : required, $defs: defs };
}

function resolveCoreMechanicalVentilationBaseSchema(schema: SchemaNode, schemaKey: string): SchemaNode | null {
  const mechVentProp = coreInfiltrationVentilationSchema(schema)?.properties?.['MechanicalVentilation'];
  if (mechVentProp?.anyOf && Array.isArray(mechVentProp.anyOf)) {
    const anyOfEntry = mechVentProp.anyOf.find((entry) => isSchemaNode(entry.additionalProperties));
    const additionalProperties = isSchemaNode(anyOfEntry?.additionalProperties)
      ? anyOfEntry.additionalProperties
      : null;
    if (additionalProperties?.$ref) {
      return resolveRefNode(schema, additionalProperties);
    }
    if (additionalProperties) {
      return additionalProperties;
    }
  } else if (isSchemaNode(mechVentProp?.additionalProperties)) {
    if (mechVentProp.additionalProperties.$ref) {
      return resolveRefNode(schema, mechVentProp.additionalProperties);
    }
    return mechVentProp.additionalProperties;
  } else if (mechVentProp) {
    return mechVentProp;
  }

  const fhsSchema = schema?.$defs?.['MechanicalVentilationFHS'];
  if (fhsSchema && fhsSchema.properties) {
    return fhsSchema;
  }
  return schema.$defs?.[schemaKey] ?? null;
}

function getCoreThermalBridgingZoneSchema(schema: SchemaNode): SchemaNode | undefined {
  return getDefsZoneDef(schema)?.properties?.ThermalBridging;
}

function resolveSchemaFromMappingEntry(schema: SchemaNode, variantRef: unknown): SchemaNode | null {
  if (!variantRef) return null;
  if (typeof variantRef === 'string') {
    return resolveRefNode(schema, { $ref: variantRef });
  }
  if (isSchemaNode(variantRef)) {
    return variantRef;
  }
  return null;
}

function matchesSchemaOptionByElementType(resolved: SchemaNode | null | undefined, option: SchemaNode | null | undefined, elementType: string): boolean {
  const title = resolved?.title || option?.title;
  const typeEnum = resolved?.properties?.type?.enum || option?.properties?.type?.enum;
  const typeConst = resolved?.properties?.type?.const || option?.properties?.type?.const;
  return title === elementType || (typeEnum && typeEnum.includes(elementType)) || typeConst === elementType;
}

/** `SpaceHeatSystem` map values: `additionalProperties` with `allOf` discriminated by `type`. */
function getFhsSpaceHeatSystemEntrySchema(schema: SchemaNode): SchemaNode | null {
  const node = schema?.properties?.SpaceHeatSystem;
  const ap = node?.additionalProperties;
  return ap && typeof ap === 'object' ? ap : null;
}

/**
 * FHS `emitters[].` item schema lives under `SpaceHeatSystem` → `WetDistribution` → `emitters.items`
 * (not `$defs.WetEmitter`).
 */
function extractFhsWetDistributionEmittersItemSchema(schema: SchemaNode): SchemaNode | null {
  const entry = getFhsSpaceHeatSystemEntrySchema(schema);
  const allOf = entry?.allOf;
  if (!Array.isArray(allOf)) return null;
  for (const block of allOf) {
    if (block?.if?.properties?.type?.const !== 'WetDistribution') continue;
    const items = block?.then?.properties?.emitters?.items;
    if (items && typeof items === 'object' && items.properties && typeof items.properties === 'object') {
      return items;
    }
  }
  return null;
}

function mergeThenPropertiesRecursive(thenBlock: SchemaNode | null | undefined): Record<string, SchemaNode> {
  if (!thenBlock) return {};
  const out: Record<string, SchemaNode> = { ...(thenBlock.properties || {}) };
  if (thenBlock.then) Object.assign(out, mergeThenPropertiesRecursive(thenBlock.then));
  if (thenBlock.else) Object.assign(out, mergeThenPropertiesRecursive(thenBlock.else));
  return out;
}

/**
 * Flatten `emitters.items` for JsonForms: merge `allOf` branches whose `if` fixes `wet_emitter_type`
 * to the geometry `subcategory` (radiator | ufh | fancoil). Nested if/then/else under `then` (e.g. the
 * radiator per-metre `length`+`c_per_m` vs lumped `c` branch) becomes a union of property *shapes*, but
 * its `required` is intentionally NOT unioned: requiring both `c_per_m` and `c` would flag the inactive
 * branch (a lumped radiator with `c` would be told "c_per_m required"). The nested conditional is
 * returned so the resolved subschema keeps it in `allOf`, where `getConditionalRequiredFieldsForMode`
 * evaluates the active branch from the data (mirrors the MEV position / PartyWall cavity pattern).
 */
function mergeFhsWetEmitterItemPropertiesForSubtype(
  items: SchemaNode,
  subtype: string | undefined,
): { properties: Record<string, SchemaNode>; required: string[]; conditional: SchemaNode | null } {
  const mergedProps: Record<string, SchemaNode> = { ...(items.properties || {}) };
  let mergedReq: string[] = Array.isArray(items.required) ? [...items.required] : [];
  let conditional: SchemaNode | null = null;
  const st = typeof subtype === 'string' && subtype.trim().length > 0 ? subtype.trim() : undefined;

  if (st && Array.isArray(items.allOf)) {
    for (const block of items.allOf) {
      const wetConst = block?.if?.properties?.wet_emitter_type?.const;
      if (wetConst !== st) continue;
      const thenB = block.then;
      if (!thenB) continue;
      Object.assign(mergedProps, mergeThenPropertiesRecursive(thenB));
      // Only the unconditional required (e.g. radiator `n`); branch-specific required stays conditional.
      mergedReq.push(...schemaStringArray(thenB.required));
      if (thenB.if && (thenB.then || thenB.else)) {
        conditional = { if: thenB.if, then: thenB.then, else: thenB.else };
      }
    }
  }

  mergedReq = Array.from(new Set(mergedReq));
  return { properties: mergedProps, required: mergedReq, conditional };
}

/**
 * Core `emitters[]` items are a `oneOf` discriminated by `wet_emitter_type`: the subtype's variant,
 * or with no subtype the union of every variant's properties (nothing required).
 */
function resolveCoreWetEmitterItemSubschema(schema: SchemaNode, subtype?: string): SchemaNode | null {
  // HEM:EPC qualifies the full-input definition's name.
  const wetDistribution = schema.$defs?.SpaceHeatSystemWetDistribution ?? schema.$defs?.hem_epc_orchestrator__models__epc__SpaceHeatSystemWetDistribution;
  const items = asSchemaNode(wetDistribution?.properties?.emitters?.items);
  const mapped = subtype ? items?.discriminator?.mapping?.[subtype] : undefined;
  const variants = (mapped ? [{ $ref: mapped }] : Array.isArray(items?.oneOf) ? items.oneOf : [])
    .map((variant) => resolveRefNode(schema, variant))
    .filter((variant): variant is SchemaNode => !!variant?.properties);
  if (variants.length === 0) return null;
  return {
    type: 'object',
    properties: Object.assign({}, ...variants.map((variant) => variant.properties)),
    required: mapped ? schemaStringArray(variants[0].required) : [],
    $defs: schema.$defs || {},
  };
}

/** Advanced Fields + validation for geometry `WetEmitter` rows (FHS emitter item keys in `extra_json`). */
function resolveFhsWetEmitterItemSubschema(schema: SchemaNode, subtype?: string): SchemaNode | null {
  const items = extractFhsWetDistributionEmittersItemSchema(schema);
  if (!items) return null;
  const { properties, required, conditional } = mergeFhsWetEmitterItemPropertiesForSubtype(items, subtype);
  return {
    type: 'object',
    properties,
    required,
    $defs: schema.$defs || {},
    allOf: conditional ? [conditional] : [],
    additionalProperties: true,
  };
}

// FHS subschema resolution (mirrors getSubschemaForElementType but uses FHS schema)
function resolveFhsElementSubschemaFromRoot(schema: SchemaNode | null, elementType: string, subtype?: string): SchemaNode | null {
  if (!schema || (!schema.$defs && !schema.properties)) {
    return null;
  }

  // Geometry `WetEmitter` ↔ FHS `SpaceHeatSystem` → `WetDistribution` → `emitters[]` item (no standalone WetEmitter def).
  if (elementType === 'WetEmitter') {
    const wet = resolveFhsWetEmitterItemSubschema(schema, subtype);
    if (wet) return wet;
  }

  // Geometry `MechanicalVentilationDuctwork` rows store one MVHR `ductwork.items` entry in `extra_json`.
  if (elementType === 'MechanicalVentilationDuctwork') {
    const item = extractFhsMvhrDuctworkItemSchema(schema);
    if (!item || !item.properties || typeof item.properties !== 'object') return null;
    return {
      type: 'object',
      properties: item.properties,
      required: Array.isArray(item.required) ? item.required : [],
      $defs: schema.$defs || {},
      allOf: Array.isArray(item.allOf) ? item.allOf : [],
    };
  }

  // Geometry `WaterPipework` rows author FHS `HotWaterSource.<source>.primary_pipework[]` entries.
  if (elementType === 'WaterPipework') {
    const item = extractFhsPrimaryWaterPipeworkItemSchema(schema);
    if (!item || !item.properties || typeof item.properties !== 'object') return null;
    return {
      type: 'object',
      properties: item.properties,
      required: Array.isArray(item.required) ? item.required : [],
      $defs: schema.$defs || {},
      allOf: Array.isArray(item.allOf) ? item.allOf : [],
    };
  }

  // Geometry `System` rows merge `extra_json` shaped like `{ HeatSourceWet: { … } }` (etc.).
  // In published roots these maps live under **root `properties`** (e.g. `properties.HeatSourceWet`),
  // not `$defs[subtype]` — resolve either so Advanced Fields and evidence pickers work.
  if (elementType === 'System' && subtype) {
    const inner = schema.$defs?.[subtype] ?? schema.properties?.[subtype];
    if (inner && typeof inner === 'object') {
      return {
        type: 'object',
        properties: {
          [subtype]: inner,
        },
        $defs: schema.$defs || {},
      };
    }
    return null;
  }

  const schemaKey = ELEMENT_TYPE_TO_SCHEMA_KEY[elementType];

  // Special handling for BuildingElement - it's not in $defs, it's a property in Zone
  let baseSchema: SchemaNode | null = null;
  if (schemaKey === 'BuildingElement') {
    // In FHS schema, Zone is a root-level property with additionalProperties
    // Structure: schema.properties.Zone.additionalProperties.properties.BuildingElement.additionalProperties
    baseSchema = resolveFhsBuildingElementBaseSchema(schema);
  } else if (schemaKey) {
    // For FHS schema, prefer FHS variants (e.g., MechanicalVentilationFHS)
    if (elementType === 'MechanicalVentilation') {
      baseSchema = resolveFhsMechanicalVentilationBaseSchema(schema, schemaKey);
    } else if (schemaKey === 'Vents') {
      // Vents are in InfiltrationVentilation.properties
      baseSchema = getFhsInfiltrationVentilationPropertySchema(schema, schemaKey);
    } else if (schemaKey === 'ThermalBridgingDetails') {
      baseSchema = resolveFhsThermalBridgingBaseSchema(schema, schemaKey);
    } else {
      // Try $defs first (for Core schema compatibility and FHS schema $defs)
      baseSchema = schema.$defs?.[schemaKey] ?? null;
    }

    // Fallback: some element types are defined as root-level sections (e.g., OnSiteGeneration, ElectricBattery)
    if (!baseSchema) {
      baseSchema = getFhsRootPropertySchema(schema, schemaKey);
    }

    // FHS ElectricBattery fields are currently declared via ElectricityFuelProperties.
    if (!baseSchema && elementType === 'ElectricBattery') {
      baseSchema = resolveFhsElectricBatteryBaseSchema(schema);
    }

    // Additional fallback: some elements are in Zone.properties (e.g., Lighting, WindowShading, etc.)
    if (!baseSchema) {
      baseSchema = getFhsZonePropertySchema(schema, schemaKey);
    }

    // Special case: Appliance maps to Appliances in FHS schema
    if (!baseSchema && elementType === 'Appliance') {
      baseSchema = getFhsRootPropertySchema(schema, 'Appliances');
    }
  }

  if (!baseSchema) {
    return null;
  }

  if (schemaKey === 'ThermalBridgingDetails' && baseSchema?.properties) {
    const mergedProps: Record<string, SchemaNode> = { ...baseSchema.properties };
    let mergedRequired: string[] = Array.isArray(baseSchema.required) ? [...baseSchema.required] : [];
    mergeAllOfThenPropertiesByType(mergedProps, mergedRequired, baseSchema.allOf, elementType);
    mergedRequired = Array.from(new Set(mergedRequired));
    return {
      type: 'object',
      properties: mergedProps,
      required: mergedRequired,
      $defs: schema.$defs || {},
      allOf: Array.isArray(baseSchema.allOf) ? baseSchema.allOf : [],
    };
  }

  // Special handling for MechanicalVentilation in FHS schema: merge conditional properties based on vent_type subtype.
  // In input_fhs.schema.json, MVHR-specific fields are provided via allOf/if/then blocks.
  if (elementType === 'MechanicalVentilation' && baseSchema?.properties) {
    const mergedProps: Record<string, SchemaNode> = { ...baseSchema.properties };
    let mergedRequired: string[] = Array.isArray(baseSchema.required) ? [...baseSchema.required] : [];
    mergeMechanicalVentilationAllOfBySubtype(mergedProps, mergedRequired, baseSchema.allOf, subtype, 'overwrite');
    mergeMechanicalVentilationNonMvhrPositionBranch(mergedProps, baseSchema.allOf, subtype);
    mergedRequired = Array.from(new Set(mergedRequired));
    return {
      type: 'object',
      properties: mergedProps,
      required: mergedRequired,
      $defs: schema.$defs || schema.properties || {},
      allOf: Array.isArray(baseSchema.allOf) ? baseSchema.allOf : []
    };
  }

  // Handle BuildingElement in FHS schema
  // FHS schema structure: BuildingElement.additionalProperties has allOf with if/then blocks (not discriminator)
  // Each if/then block checks type === "BuildingElementOpaque" etc. and adds conditional properties
  if (schemaKey === 'BuildingElement') {
    if (baseSchema && baseSchema.properties) {
      // Start with base properties
      const mergedProps: Record<string, SchemaNode> = { ...baseSchema.properties };
      let mergedRequired: string[] = Array.isArray(baseSchema.required) ? [...baseSchema.required] : [];

      // Merge conditional properties from allOf blocks based on element type
      const allOf = baseSchema.allOf;
      if (elementType && Array.isArray(allOf)) {
        for (const block of allOf) {
          const ifCond = block?.if;
          if (!ifCond || !fhsBuildingElementAllOfTypeMatches(ifCond, elementType) || !block.then) continue;

          const thenProps = block.then.properties;
          const thenReq = block.then.required;
          if (thenProps && typeof thenProps === 'object') {
            Object.assign(mergedProps, thenProps);
          }
          if (Array.isArray(thenReq)) {
            mergedRequired.push(...thenReq);
          }

          if (elementType === 'BuildingElementGround') {
            mergeFhsGroundNestedFloorTypeAllOf(mergedProps, mergedRequired, block.then, subtype);
          }
          if (elementType === 'BuildingElementPartyWall') {
            mergeFhsPartyWallNestedAllOf(mergedProps, block.then);
          }
        }
      }

      // `oneOf` alternatives (thermal resistance or U-value): when the type forbids all but one
      // (a9 party wall: `u_value: false`), that one is required.
      if (Array.isArray(baseSchema.oneOf)) {
        const open = baseSchema.oneOf.filter((branch: { required?: string[] }) =>
          (branch.required ?? []).every((field) => (mergedProps as Record<string, unknown>)[field] !== false));
        if (open.length === 1) mergedRequired.push(...(open[0].required ?? []));
      }

      // De-dupe required
      mergedRequired = Array.from(new Set(mergedRequired));

      return {
        type: 'object',
        properties: mergedProps,
        required: mergedRequired,
        $defs: schema.$defs || schema.properties || {},
        // Preserve raw `allOf` so `getFHSConditionalRequiredFields` can evaluate nested if/then
        // (e.g. BuildingElementGround → floor_type variants) while Advanced Fields still strip it for JsonForms.
        allOf: Array.isArray(baseSchema.allOf) ? baseSchema.allOf : [],
      };
    }

    // Fallback: return baseSchema with properties if available
    return {
      type: 'object',
      properties: (baseSchema && baseSchema.properties) ? baseSchema.properties : {},
      required: (baseSchema && baseSchema.required) ? baseSchema.required : [],
      $defs: schema.$defs || schema.properties || {},
      allOf: Array.isArray(baseSchema?.allOf) ? baseSchema.allOf : [],
    };
  }

  // Handle BuildingElement which is a oneOf union (Core schema pattern, fallback)
  if (baseSchema.oneOf) {
    const floorTypeToVariant: Record<string, string> = {
      'Suspended_floor': 'BuildingElementGroundSuspendedFloor',
      'Heated_basement': 'BuildingElementGroundHeatedBasement',
      'Unheated_basement': 'BuildingElementGroundUnheatedBasement',
      'Slab_edge_insulation': 'BuildingElementGroundSlabEdgeInsulation',
      'Slab_no_edge_insulation': 'BuildingElementGroundSlabNoEdgeInsulation'
    };

    const resolveRef = (ref: unknown): SchemaNode | null => {
      return resolveRefNode(schema, ref);
    };

    let specificSchema: SchemaNode | null = null;
    for (let i = 0; i < baseSchema.oneOf.length; i++) {
      const item = baseSchema.oneOf[i];

      // Check for discriminator with floor_type (for BuildingElementGround)
      if (item.discriminator && item.discriminator.propertyName === 'floor_type') {
        if (elementType === 'BuildingElementGround' && subtype) {
          const mapping = item.discriminator.mapping || {};
          const variantRef = mapping[subtype];
          if (variantRef) {
            const refName = variantRef.replace('#/$defs/', '');
            specificSchema = schema.$defs?.[refName] ?? null;
            if (specificSchema) break;
          }
        }
        continue;
      }

      const resolved = resolveRef(item);
      if (resolved && resolved.title) {
        if (elementType === 'BuildingElementGround' && subtype) {
          const expectedVariant = floorTypeToVariant[subtype];
          if (expectedVariant && resolved.title === expectedVariant) {
            specificSchema = resolved;
            break;
          }
        } else if (resolved.title === elementType || resolved.title.startsWith(elementType)) {
          specificSchema = resolved;
          break;
        }
      }
    }

    if (!specificSchema && elementType === 'BuildingElementGround') {
      // Fallback: use first BuildingElementGround variant
      for (const item of baseSchema.oneOf) {
        if (item.discriminator && item.discriminator.propertyName === 'floor_type') {
          const mapping = item.discriminator.mapping || {};
          const firstVariantRef = Object.values(mapping)[0] as string;
          if (firstVariantRef) {
            const refName = firstVariantRef.replace('#/$defs/', '');
            specificSchema = schema.$defs?.[refName] ?? null;
            break;
          }
        }
      }
    }

    if (specificSchema) {
      return {
        type: 'object',
        properties: specificSchema.properties || {},
        required: specificSchema.required || [],
        $defs: schema.$defs,
        // Include allOf for conditional requirements
        allOf: specificSchema.allOf || []
      };
    }
  }

  // For other schemas (including BuildingElement with anyOf), return with allOf for conditional requirements
  // In FHS schema, BuildingElement has allOf at the additionalProperties level
  return {
    type: 'object',
    properties: baseSchema.properties || {},
    required: baseSchema.required || [],
    $defs: schema.$defs,
    allOf: baseSchema.allOf || [] // Include allOf for conditional requirements (e.g., Suspended_floor)
  };
}

export function getFHSSubschemaForElementType(elementType: string, subtype?: string): SchemaNode | null {
  return resolveFhsElementSubschemaFromRoot(getFHSSchemaObject(), elementType, subtype);
}

// Helper to parse schema conditional requirements.
//
// Walks the subschema's `allOf` array and recursively evaluates `if/then/else`, nested `allOf`,
// and `then.oneOf` (alternative required-sets) to produce a flat list of fields the UI should
// surface as required.
//
// `oneOf` semantics: schema requires exactly one branch to be satisfied. If any branch's
// `required` fields are all already present on the element, no hint is produced. Otherwise the
// first branch's `required` is surfaced as a canonical "fill these to satisfy the schema" hint.
// (Strict XOR enforcement, e.g. `not: { required: [SFP] }`, is left to AJV at save time.)
export function getConditionalRequiredFieldsForMode(
  useFHSSchema: boolean,
  elementType: string,
  elementData: Record<string, unknown> | null | undefined,
  subtype?: string
): string[] {
  const subschema = getElementSubschemaForMode(useFHSSchema, elementType, subtype);
  if (!subschema || !subschema.allOf || !Array.isArray(subschema.allOf)) {
    return [];
  }

  // Some discriminator fields (e.g. `party_wall_cavity_type`) live in `extra_json` rather than at the
  // top of the element. Fall back to `extra_json` so schema if/then conditions still evaluate.
  const readConditionValue = (propKey: string): unknown => {
    const top = elementData?.[propKey];
    if (top !== undefined) return top;
    const extraJson = isRecord(elementData?.extra_json) ? elementData.extra_json : null;
    return extraJson?.[propKey];
  };

  const fieldHasValue = (field: string): boolean => {
    const v = readConditionValue(field);
    return v !== undefined && v !== null && v !== '';
  };

  const conditionMatches = (condition: SchemaNode | null | undefined): boolean => {
    if (!condition) return false;
    // `if: { required: [...] }` (e.g. radiator per-metre branch keyed on `length`): the condition
    // holds when every listed field is present, matching JSON Schema `required` semantics.
    // Beside other keywords (a9's party wall lining: `required` + `anyOf`) it only guards them.
    if (Array.isArray(condition.required)) {
      if (!condition.required.every(fieldHasValue)) return false;
      if (!condition.properties && !condition.not && !condition.anyOf && !condition.oneOf) return true;
    }
    if (condition.properties && typeof condition.properties === 'object') {
      for (const [propKey, propValue] of Object.entries(condition.properties)) {
        if (propValue && 'const' in propValue) {
          if (readConditionValue(propKey) === propValue.const) return true;
        }
        // A numeric range (e.g. a roof's `pitch` up to 60) holds only for a value inside it.
        if (propValue && ('minimum' in propValue || 'maximum' in propValue)) {
          const value = readConditionValue(propKey);
          if (typeof value === 'number'
            && !(typeof propValue.minimum === 'number' && value < propValue.minimum)
            && !(typeof propValue.maximum === 'number' && value > propValue.maximum)) return true;
        }
      }
    }
    if (condition.not) return !conditionMatches(condition.not as SchemaNode);
    if (Array.isArray(condition.anyOf)) {
      for (const option of condition.anyOf) {
        if (conditionMatches(option)) return true;
      }
    }
    if (Array.isArray(condition.oneOf)) {
      for (const option of condition.oneOf) {
        if (conditionMatches(option)) return true;
      }
    }
    return false;
  };

  const conditionalRequired: string[] = [];

  // Recursively collect required fields from a `then` or `else` block (or any schema fragment with
  // `required`/`allOf`/`oneOf`).
  const applyBlock = (block: SchemaNode | null | undefined): void => {
    if (!block) return;

    if (Array.isArray(block.required)) {
      conditionalRequired.push(...block.required);
    }

    // A nested `if`/`then` beside `required` (e.g. a window's orientation360 unless it is level).
    if (block.if) {
      applyBlock(conditionMatches(block.if) ? block.then : block.else);
    }

    if (Array.isArray(block.allOf)) {
      for (const nested of block.allOf) {
        if (!nested?.if) {
          // No `if` — `allOf` member just contributes its own `required` / nested structure.
          applyBlock(nested);
          continue;
        }
        if (conditionMatches(nested.if)) {
          applyBlock(nested.then);
        } else {
          applyBlock(nested.else);
        }
      }
    }

    if (Array.isArray(block.oneOf) && block.oneOf.length > 0) {
      const anySatisfied = block.oneOf.some((branch) =>
        branch && Array.isArray(branch.required) && branch.required.every(fieldHasValue)
      );
      if (!anySatisfied) {
        const first = block.oneOf[0];
        if (first && Array.isArray(first.required)) {
          conditionalRequired.push(...first.required);
        }
      }
    }
  };

  for (const block of subschema.allOf) {
    // A plain `oneOf` (U-value or thermal resistance) asks for one of its branches.
    if (block && !block.if && Array.isArray(block.oneOf)) applyBlock(block);
    if (!block || !block.if) continue;
    if (conditionMatches(block.if)) {
      applyBlock(block.then);
    } else {
      applyBlock(block.else);
    }
  }

  return conditionalRequired;
}

// Backwards-compatible FHS wrapper for existing callers.
export function getFHSConditionalRequiredFields(
  elementType: string,
  elementData: Record<string, unknown> | null | undefined,
  subtype?: string
): string[] {
  return getConditionalRequiredFieldsForMode(true, elementType, elementData, subtype);
}

// Test-only helpers to inject schema without fetch
export function __setSchemaObjectForTests(obj: SchemaNode | null): void {
  schemaObj = obj;
  try { strictestIntegerKeysCache.clear(); } catch { /* swallow: best-effort */ }
  compiledPropValidatorCore = new WeakMap();
  normalizedSystemSubtypeNodesCore = new WeakMap();
}
export function __resetSchemaCacheForTests(): void {
  schemaLoadFailures.core = false;
  schemaText = null;
  schemaObj = null;
  preloadCoreSchemaPromise = null;
  try { strictestIntegerKeysCache.clear(); } catch { /* swallow: best-effort */ }
  compiledPropValidatorCore = new WeakMap();
  normalizedSystemSubtypeNodesCore = new WeakMap();
}

// Advanced fields utilities
function resolveCoreElementSubschemaFromRoot(schema: SchemaNode | null, elementType: string, subtype?: string): SchemaNode | null {
  if (!schema || !schema.$defs) {
    return null;
  }

  // See resolveFhsElementSubschemaFromRoot: System `extra_json` follows HeatSourceWet / HotWaterSource / SpaceCoolSystem.
  if (elementType === 'System' && subtype) {
    const inner = schema.$defs?.[subtype] ?? schema.properties?.[subtype];
    if (inner && typeof inner === 'object') {
      return {
        type: 'object',
        properties: {
          [subtype]: inner,
        },
        $defs: schema.$defs || {},
      };
    }
    return null;
  }

  // Core and EPC name no WaterPipework entry; a tank's `primary_pipework` item is the pipework a row authors.
  if (elementType === 'WaterPipework' && !schema.$defs.WaterPipework) {
    const tank = Object.values(schema.$defs).find((def) => isSchemaNode(def?.properties?.primary_pipework));
    const alternatives = tank?.properties?.primary_pipework?.anyOf;
    const arrayBranch = Array.isArray(alternatives) ? alternatives.find((branch) => branch?.items) : tank?.properties?.primary_pipework;
    const item = arrayBranch?.items ? dereferenceSchemaNodeInRoot(arrayBranch.items, schema) as SchemaNode : null;
    if (item?.properties) {
      return { type: 'object', properties: item.properties, required: Array.isArray(item.required) ? item.required : [], $defs: schema.$defs };
    }
  }

  if (elementType === 'WetEmitter') {
    const fromShs = resolveFhsWetEmitterItemSubschema(schema, subtype) ?? resolveCoreWetEmitterItemSubschema(schema, subtype);
    if (fromShs) return fromShs;
  }

  // Core names the window shading item `WindowShadingObject`; FHS names it `WindowShading`.
  if (elementType === 'WindowShading' && !schema.$defs.WindowShading && schema.$defs.WindowShadingObject) {
    return { ...schema.$defs.WindowShadingObject, $defs: schema.$defs };
  }

  const resolveGroundSubtypeSchema = (candidate: SchemaNode | null): SchemaNode | null => {
    if (elementType !== 'BuildingElementGround' || !subtype || !candidate?.oneOf || !Array.isArray(candidate.oneOf)) {
      return candidate;
    }

    const floorTypeToVariant: Record<string, string> = {
      'Suspended_floor': 'BuildingElementGroundSuspendedFloor',
      'Heated_basement': 'BuildingElementGroundHeatedBasement',
      'Unheated_basement': 'BuildingElementGroundUnheatedBasement',
      'Slab_edge_insulation': 'BuildingElementGroundSlabEdgeInsulation',
      'Slab_no_edge_insulation': 'BuildingElementGroundSlabNoEdgeInsulation',
    };

    const resolveRef = (ref: unknown): SchemaNode | null => {
      return resolveRefNode(schema, ref);
    };

    for (const item of candidate.oneOf) {
      if (item?.discriminator?.propertyName === 'floor_type') {
        const mapping = item.discriminator.mapping || {};
        const variantRef = mapping[subtype];
        if (typeof variantRef === 'string') {
          const refName = variantRef.replace('#/$defs/', '');
          return schema.$defs?.[refName] || candidate;
        }
      }

      const resolved = resolveRef(item);
      const expectedVariant = floorTypeToVariant[subtype];
      if (resolved?.title && expectedVariant && resolved.title === expectedVariant) {
        return resolved;
      }
    }

    return candidate;
  };

  const schemaKey = ELEMENT_TYPE_TO_SCHEMA_KEY[elementType];

  // Special handling for BuildingElement - it's not in $defs, it's a property in Zone/ZoneFHS
  let baseSchema: SchemaNode | null = null;
  if (schemaKey === 'BuildingElement') {
    // Try to find BuildingElement in Zone or ZoneFHS properties
    const buildingElementAdditionalProps = getCoreBuildingElementContainerSchema(schema);
    if (buildingElementAdditionalProps) {
      // BuildingElement is defined as additionalProperties with oneOf or anyOf
      baseSchema = buildingElementAdditionalProps;

        // Check if it's an anyOf with discriminator (FHS pattern in Core schema too)
      if (baseSchema.anyOf && Array.isArray(baseSchema.anyOf)) {
        for (const branch of baseSchema.anyOf) {
          if (isSchemaNode(branch.additionalProperties) && branch.additionalProperties.discriminator) {
            const discriminator = branch.additionalProperties.discriminator;

            if (discriminator.propertyName === 'type') {
              const mapping = discriminator.mapping || {};
              const variantRef = mapping[elementType];

              if (variantRef) {
                const specificSchema = resolveGroundSubtypeSchema(
                  resolveSchemaFromMappingEntry(schema, variantRef),
                );

                if (specificSchema && specificSchema.properties) {
                  return {
                    type: 'object',
                    properties: specificSchema.properties,
                    required: specificSchema.required || [],
                    // Conditional requirements (a party wall's lining, a roof's flag, U or R) show while editing.
                    ...(Array.isArray(specificSchema.allOf) ? { allOf: specificSchema.allOf } : {}),
                    $defs: schema.$defs
                  };
                }
              }
            }
          }
        }
      }
    }
  } else if (schemaKey) {
    // Special handling for MechanicalVentilation - check InfiltrationVentilation.properties path
    if (elementType === 'MechanicalVentilation') {
      baseSchema = resolveCoreMechanicalVentilationBaseSchema(schema, schemaKey);
    } else if (schemaKey === 'Vents') {
      // Core declares them under $defs.InfiltrationVentilation.properties, as maps of a $ref.
      baseSchema = resolveRefNode(schema, unwrapAdditionalProperties(coreInfiltrationVentilationSchema(schema)?.properties?.[schemaKey]));
    } else {
      // For other element types, prefer $defs entry when available
      baseSchema = schema.$defs[schemaKey];
    }

    // Fallback: some element types (e.g. OnSiteGeneration) are defined as
    // root-level sections rather than $defs entries.
    if (!baseSchema && schema.properties && schema.properties[schemaKey]) {
      baseSchema = schema.properties[schemaKey];
    }
    // HEM:EPC names each appliance under the root `Appliances` (the oven and hob take an energy
    // supply). A row is one named appliance; with no key chosen it states nothing yet.
    if (!baseSchema && elementType === 'Appliance') {
      const appliances = rootAppliancesSchema(schema);
      if (appliances) {
        const entry = subtype ? appliances.properties?.[subtype] : undefined;
        const named = entry ? dereferenceSchemaNodeInRoot(entry, schema) as SchemaNode : undefined;
        return {
          type: 'object',
          properties: named?.properties ?? {},
          required: Array.isArray(named?.required) ? named.required : [],
          $defs: schema.$defs,
        };
      }
    }
    // HEM:EPC declares the battery only on the electricity supply.
    if (!baseSchema && elementType === 'ElectricBattery') {
      baseSchema = schema.$defs?.ElectricityFuelProperties?.properties?.ElectricBattery ?? null;
    }
  }

  // Special handling for ThermalBridgingDetails - it can be:
  // 1. A $defs entry with oneOf (input.schema.json)
  // 2. A property in Zone with anyOf -> additionalProperties -> discriminator (legacy bundled schema shape)
  // This MUST be checked BEFORE the baseSchema null check, because ThermalBridgingDetails
  // might not exist in $defs but exists in Zone properties
  if (schemaKey === 'ThermalBridgingDetails') {
    // Case 1: Check if it's in Zone properties (FHS schema)
    const thermalBridgingProp = getCoreThermalBridgingZoneSchema(schema);

    if (thermalBridgingProp) {
      // Check if it's an anyOf with additionalProperties
      if (thermalBridgingProp.anyOf && Array.isArray(thermalBridgingProp.anyOf)) {
        for (const branch of thermalBridgingProp.anyOf) {
          if (isSchemaNode(branch.additionalProperties) && branch.additionalProperties.discriminator) {
            const discriminator = branch.additionalProperties.discriminator;

            if (discriminator.propertyName === 'type') {
              const mapping = discriminator.mapping || {};
              const variantRef = mapping[elementType];

              if (variantRef) {
                const specificSchema = resolveSchemaFromMappingEntry(schema, variantRef);

                if (specificSchema && specificSchema.properties) {
                  return {
                    type: 'object',
                    properties: specificSchema.properties,
                    required: specificSchema.required || [],
                    $defs: schema.$defs
                  };
                }
              }
            }
          }
        }
      }
    }

    // Case 2: Check if baseSchema has oneOf (non-FHS schema)
    if (baseSchema && baseSchema.oneOf && Array.isArray(baseSchema.oneOf)) {
      const resolveRef = (ref: unknown): SchemaNode | null => {
        return resolveRefNode(schema, ref);
      };

      for (const option of baseSchema.oneOf) {
        const resolved = resolveRef(option);
        if (matchesSchemaOptionByElementType(resolved, option, elementType)) {
          const props = resolved?.properties || option?.properties;
          if (props) {
            return {
              type: 'object',
              properties: props,
              required: resolved?.required || option?.required || [],
              $defs: schema.$defs
            };
          }
        }
      }

      // Debug: log if we couldn't find a match for BuildingElement types
      // (avoid relying on schemaKey's narrowed type in this block)
      if (elementType && elementType.startsWith('BuildingElement')) {
        console.warn(`[schemaCache] Could not find oneOf match for ${elementType}`, {
          oneOfCount: baseSchema.oneOf.length,
          oneOfTitles: baseSchema.oneOf.map((o) => {
            const r = resolveRef(o);
            return r?.title || o?.title || r?.properties?.type?.const || o?.properties?.type?.const || 'unknown';
          }).slice(0, 5)
        });
      }
    }

    // If we couldn't resolve it through either case, return null
    return null;
  }

  // Now check if baseSchema exists (for all other element types)
  if (!baseSchema) {
    return null;
  }

  // Special handling for MechanicalVentilation - merge conditional properties from allOf blocks
  // This works for both Core and FHS schemas, making Advanced Fields show all relevant fields
  if (elementType === 'MechanicalVentilation' && baseSchema) {
    const epcVariant = resolveEpcMechanicalVentilationVariant(schema, subtype);
    if (epcVariant) return epcVariant;
    if (baseSchema.properties) {
      const mergedProps: Record<string, SchemaNode> = { ...baseSchema.properties };
      let mergedRequired: string[] = Array.isArray(baseSchema.required) ? [...baseSchema.required] : [];

      mergeMechanicalVentilationAllOfBySubtype(mergedProps, mergedRequired, baseSchema.allOf, subtype, 'overwrite');

      // If subtype is provided and Core schema doesn't have allOf, also merge FHS conditional properties
      // This ensures Advanced Fields show all possible fields (Core base + FHS conditionals)
      // This is schema-driven and flexible - no hardcoding of vent_type values
      if (subtype && (!baseSchema.allOf || !Array.isArray(baseSchema.allOf) || baseSchema.allOf.length === 0)) {
        try {
          const fhsSchema = getFHSSchemaObject();
          if (fhsSchema) {
            // Find MechanicalVentilation in FHS schema
            // FHS schema structure: properties.InfiltrationVentilation.properties.MechanicalVentilation.additionalProperties
            const fhsMvProp = fhsSchema.properties?.['InfiltrationVentilation']?.properties?.['MechanicalVentilation'];
            const fhsMvSchema = isSchemaNode(fhsMvProp?.additionalProperties)
              ? fhsMvProp.additionalProperties
              : fhsMvProp;
            if (fhsMvSchema?.allOf && Array.isArray(fhsMvSchema.allOf)) {
              mergeMechanicalVentilationAllOfBySubtype(
                mergedProps,
                mergedRequired,
                fhsMvSchema.allOf,
                subtype,
                'fillMissing',
              );
            } else {
              // Debug: log if FHS schema structure is unexpected
              console.warn(`[schemaCache] FHS MechanicalVentilation schema missing allOf blocks`, {
                hasFhsMvProp: !!fhsMvProp,
                hasFhsMvSchema: !!fhsMvSchema,
                hasAllOf: !!fhsMvSchema?.allOf,
                allOfLength: Array.isArray(fhsMvSchema?.allOf) ? fhsMvSchema.allOf.length : 0
              });
            }
          } else {
            // Debug: log if FHS schema isn't loaded
            console.warn(`[schemaCache] FHS schema not loaded when merging MechanicalVentilation properties for subtype: ${subtype}`);
          }
        } catch (e) {
          // If FHS schema isn't loaded or accessible, continue with Core schema only
          console.warn(`[schemaCache] Error merging FHS conditional properties for MechanicalVentilation:`, e);
        }
      }

      // De-dupe required
      mergedRequired = Array.from(new Set(mergedRequired));
      return {
        type: 'object',
        properties: mergedProps,
        required: mergedRequired,
        $defs: schema.$defs
      };
    }
  }

  // Special handling for OnSiteGeneration:
  // The root-level OnSiteGeneration schema is an anyOf wrapper whose first
  // branch is an object with additionalProperties -> oneOf -> $ref to
  // PhotovoltaicSystem. For Advanced Fields we want the *inner* PV schema
  // (PhotovoltaicSystem) so that JsonForms can see its properties directly.
  if (elementType === 'OnSiteGeneration') {
    try {
      // Example structure:
      // "OnSiteGeneration": {
      //   "anyOf": [
      //     {
      //       "type": "object",
      //       "additionalProperties": {
      //         "discriminator": { ... },
      //         "oneOf": [ { "$ref": "#/$defs/PhotovoltaicSystem" } ]
      //       }
      //     },
      //     { "type": "null" }
      //   ]
      // }
      const anyOf = baseSchema.anyOf;
      if (Array.isArray(anyOf) && anyOf.length > 0) {
        const firstBranch = anyOf[0];
        const additionalProps = firstBranch && firstBranch.additionalProperties;
        if (isSchemaNode(additionalProps) && Array.isArray(additionalProps.oneOf) && additionalProps.oneOf.length > 0) {
          const firstOption = additionalProps.oneOf[0];
          const ref = firstOption.$ref as string | undefined;
          if (ref && ref.startsWith('#/$defs/')) {
            const refName = ref.replace('#/$defs/', '');
            const pvSchema = schema.$defs[refName];
            if (pvSchema && pvSchema.properties) {
              return {
                type: 'object',
                properties: pvSchema.properties,
                required: pvSchema.required || [],
                $defs: schema.$defs
              };
            }
          }
        }
      }
      // If we can't resolve the inner PV schema, fall through to the
      // generic handling below so we don't break other behavior.
    } catch (e) {
      // Be defensive: any error here should not break the app; just
      // fall back to the generic path.
      console.warn('[schemaCache] Failed to resolve OnSiteGeneration subschema:', e);
    }
  }

  // Handle BuildingElement which is a oneOf union
  if (baseSchema.oneOf) {
    // Map element types to possible schema titles (handles FHS variants)
    const titleVariants: Record<string, string[]> = {
      'BuildingElementOpaque': ['BuildingElementOpaque', 'BuildingElementOpaqueFHS'],
      'BuildingElementTransparent': ['BuildingElementTransparent', 'BuildingElementTransparentFHS'],
      'BuildingElementGround': ['BuildingElementGround', 'BuildingElementGroundHeatedBasement', 'BuildingElementGroundSlabEdgeInsulation', 'BuildingElementGroundSlabNoEdgeInsulation', 'BuildingElementGroundSuspendedFloor', 'BuildingElementGroundUnheatedBasement'],
      'BuildingElementAdjacentConditionedSpace': ['BuildingElementAdjacentConditionedSpace'],
      // Core titles the variant without the underscore.
      'BuildingElementAdjacentUnconditionedSpace_Simple': ['BuildingElementAdjacentUnconditionedSpace_Simple', 'BuildingElementAdjacentUnconditionedSpaceSimple'],
      'BuildingElementPartyWall': ['BuildingElementPartyWall']
    };

    // Map floor_type values to BuildingElementGround schema variant names
    const floorTypeToVariant: Record<string, string> = {
      'Suspended_floor': 'BuildingElementGroundSuspendedFloor',
      'Heated_basement': 'BuildingElementGroundHeatedBasement',
      'Unheated_basement': 'BuildingElementGroundUnheatedBasement',
      'Slab_edge_insulation': 'BuildingElementGroundSlabEdgeInsulation',
      'Slab_no_edge_insulation': 'BuildingElementGroundSlabNoEdgeInsulation'
    };

    // Helper to resolve $ref to actual schema definition
    const resolveRef = (ref: unknown): SchemaNode | null => {
      return resolveRefNode(schema, ref);
    };

    // Helper to check if a resolved schema matches the element type
    const matchesElementType = (resolved: SchemaNode | null): boolean => {
      if (!resolved) return false;
      const title = resolved.title;
      if (!title) return false;

      // For BuildingElementGround with subtype, match the specific variant
      if (elementType === 'BuildingElementGround' && subtype) {
        const expectedVariant = floorTypeToVariant[subtype];
        if (expectedVariant && title === expectedVariant) {
          return true;
        }
      }

      if (elementType === 'BuildingElementAdjacentUnconditionedSpace_Simple' && subtype === 'ZoneUnconditioned') {
        return title === 'BuildingElementAdjacentUnconditionedZone';
      }

      // Check exact match first
      if (title === elementType) return true;

      // Check against title variants
      const variants = titleVariants[elementType];
      if (variants && variants.includes(title)) return true;

      // For BuildingElementOpaque/Transparent, also check if title starts with elementType
      if (elementType === 'BuildingElementOpaque' && title.startsWith('BuildingElementOpaque')) return true;
      if (elementType === 'BuildingElementTransparent' && title.startsWith('BuildingElementTransparent')) return true;

      return false;
    };

    // Resolve all oneOf items and find the matching one
    let specificSchema: SchemaNode | null = null;
    for (let i = 0; i < baseSchema.oneOf.length; i++) {
      const item = baseSchema.oneOf[i];

      // Check if this item has a discriminator with floor_type (for BuildingElementGround)
      if (item.discriminator && item.discriminator.propertyName === 'floor_type') {
        // This is the BuildingElementGround discriminator - use the mapping directly
        if (elementType === 'BuildingElementGround' && subtype) {
          const mapping = item.discriminator.mapping || {};
          const variantRef = mapping[subtype];
          if (variantRef) {
            const refName = variantRef.replace('#/$defs/', '');
            specificSchema = schema.$defs[refName];
            if (specificSchema) break;
          }
        }
        continue; // Skip this discriminator item if we're not looking for BuildingElementGround
      }

      const resolved = resolveRef(item);
      if (matchesElementType(resolved)) {
        specificSchema = resolved;
        break;
      }
    }

    if (!specificSchema) {
      // For BuildingElementGround, if no subtype match, try to find any BuildingElementGround variant
      if (elementType === 'BuildingElementGround') {
        // Look for any BuildingElementGround variant in the discriminator
        for (const item of baseSchema.oneOf) {
          if (item.discriminator && item.discriminator.propertyName === 'floor_type') {
            const mapping = item.discriminator.mapping || {};
            // Use the first available variant as fallback
            const firstVariantRef = Object.values(mapping)[0] as string;
            if (firstVariantRef) {
              const refName = firstVariantRef.replace('#/$defs/', '');
              specificSchema = schema.$defs[refName];
              break;
            }
          }
        }
      }

      if (!specificSchema) {
        // Try to find any variant that matches the element type (without subtype)
        for (const item of baseSchema.oneOf) {
          const resolved = resolveRef(item);
          if (matchesElementType(resolved)) {
            specificSchema = resolved;
            break;
          }
        }
      }

      // Last resort: return null instead of using first option (which might be wrong type)
      if (!specificSchema) {
        return null;
      }
    }

    if (specificSchema) {
      // Create a minimal schema with $defs for reference resolution
      return {
        type: 'object',
        // Only expose the properties of the exact subtype; do not bleed in union-level props like 'Type'
        properties: specificSchema.properties || {},
        required: specificSchema.required || [],
        // Conditional requirements (a party wall's lining, a roof's flag, U or R) show while editing.
        ...(Array.isArray(specificSchema.allOf) ? { allOf: specificSchema.allOf } : {}),
        $defs: schema.$defs // Include all definitions for reference resolution
      };
    }
  }

  // Handle schemas with additionalProperties (like HeatSourceWet)
  if (isSchemaNode(baseSchema.additionalProperties) && !baseSchema.properties) {
    // For additionalProperties schemas, we need to resolve the referenced schema
    const additionalSchema = baseSchema.additionalProperties;
    let resolvedSchema: SchemaNode | null = additionalSchema;

    // If it's a $ref, resolve it
    if (additionalSchema.$ref) {
      const refName = additionalSchema.$ref.replace('#/$defs/', '');
      resolvedSchema = schema.$defs[refName];
    }

    // If the resolved schema is a oneOf, we need to handle it differently
    if (resolvedSchema && resolvedSchema.oneOf) {
      // For now, return the first option as a representative schema
      // In the future, we might want to handle this more sophisticatedly
      const firstOption = resolvedSchema.oneOf[0];
      if (firstOption && firstOption.properties) {
        return {
          type: 'object',
          properties: firstOption.properties,
          required: firstOption.required || [],
          $defs: schema.$defs
        };
      }
    }

    // Fallback: return the resolved schema if it has properties
    if (resolvedSchema && resolvedSchema.properties) {
      return {
        type: 'object',
        properties: resolvedSchema.properties,
        required: resolvedSchema.required || [],
        $defs: schema.$defs
      };
    }
  }

  if (!baseSchema.properties) baseSchema = sectionObjectSchema(schema, baseSchema) ?? baseSchema;

  // For other schemas, create a minimal schema with $defs
  // Ensure we always return an object with properties (even if empty)
  const result: SchemaNode = {
    type: 'object',
    properties: baseSchema.properties || {},
    required: baseSchema.required || [],
    $defs: schema.$defs || schema.properties || {} // Include all definitions for reference resolution
  };

  // Include allOf if it exists (for conditional requirements)
  if (baseSchema.allOf && Array.isArray(baseSchema.allOf)) {
    result.allOf = baseSchema.allOf;
  }

  return result;
}

export function getSubschemaForElementType(elementType: string, subtype?: string): SchemaNode | null {
  return resolveCoreElementSubschemaFromRoot(getSchemaObject(), elementType, subtype);
}

/** Resolve an element subschema from an already-selected published root (`input_core` vs `input_fhs`). */
export function resolveElementSubschemaForProfile(
  schemaRoot: SchemaNode | null,
  profile: 'core' | 'fhs',
  elementType: string,
  subtype?: string,
): SchemaNode | null {
  if (!schemaRoot) return null;
  return profile === 'fhs'
    ? resolveFhsElementSubschemaFromRoot(schemaRoot, elementType, subtype)
    : resolveCoreElementSubschemaFromRoot(schemaRoot, elementType, subtype);
}

// Base fields that should NOT appear in advanced fields (already handled in standard UI)
export function getBaseFieldsForElementType(elementType: string): string[] {
  const baseFieldsMap: Record<string, string[]> = {
    'BuildingElementOpaque': [
      'width', 'height', 'area', 'pitch', 'orientation360', 'base_height',
      'is_unheated_pitched_roof', 'is_external_door', 'parent_element', 'Type', 'type'
    ],
    'BuildingElementTransparent': [
      'width', 'height', 'area', 'pitch', 'orientation360', 'base_height',
      'frame_area_fraction', 'free_area_height', 'mid_height', 'max_window_open_area', 'parent_element', 'Type', 'type'
    ],
    'BuildingElementGround': [
      'width', 'height', 'area', 'total_area', 'perimeter', 'floor_type',
      'depth_basement_floor', 'thickness_walls', 'parent_element', 'Type', 'type', 'pitch'
    ],
    'BuildingElementAdjacentConditionedSpace': [
      'width', 'height', 'area', 'pitch', 'parent_element', 'Type', 'type'
    ],
    'BuildingElementAdjacentUnconditionedSpace_Simple': [
      'width', 'height', 'area', 'pitch', 'parent_element', 'Type', 'type', 'ZoneUnconditioned'
    ],
    'BuildingElementPartyWall': [
      'u_value', 'u_value_whole_wall', 'thermal_resistance_construction',
      'width',
      'height',
      'area',
      'pitch',
      'party_wall_cavity_type',
      'party_wall_lining_type',
      'thermal_resistance_cavity',
      'parent_element',
      'Type',
      'type'
    ],
    'ThermalBridgeLinear': [
      'length', 'linear_thermal_transmittance', 'parent_element', 'type'
    ],
    'ThermalBridgePoint': [
      'heat_transfer_coeff', 'parent_element', 'type'
    ],
    'WindowShading': [
      'shading_type', 'depth', 'width', 'height', 'distance', 'transparency', 'type', 'parent_element'
    ],
    'Lighting': [
      'simplified_lighting', 'efficacy', 'count', 'power', 'bulbs'
    ],
    'MechanicalVentilationDuctwork': [
      'duct_type', 'length', 'parent_element'
    ],
    'WaterPipework': [
      'simplified_pipework', 'location', 'pipework_type', 'length'
    ],
    'WetEmitter': [
      'subcategory', 'unit_number', 'parent_element', 'wet_emitter_type'
    ],
    'Appliance': [
      // The appliance form asks for the energy supply where the target takes one.
      'appliancekey', 'parent_element', 'EnergySupply'
    ],
    'HotWaterDemand': [
      'subcategory', 'size', 'flowrate', 'rated_power', 'parent_element',
      // Container fields that get populated from CSV - not for manual editing
      'Bath', 'Shower', 'Other', 'Distribution'
    ],
    'ContextShading': [
      'shading_type', 'start_angle', 'end_angle', 'parent_element'
    ],
    'Vents': [
      'mid_height_air_flow_path', 'area_cm2', 'orientation360', 'pitch', 'parent_element'
    ],
    'MechanicalVentilation': [
      'vent_type'
    ],
    // On-site PV: keep core geometric + primary capacity fields in the main UI,
    // everything else (ventilation, inverter, EnergySupply, shading, etc.)
    // should appear in Advanced Fields.
    'OnSiteGeneration': [
      'type', 'Type', // schema/type markers
      'peak_power',
      'pitch',
      'orientation360',
      'base_height',
      'height',
      'width',
      'area',
      'zoneId',
      // A schema that lists a system's panels: the converter writes this row as its panel.
      'panels',
    ],
    // ElectricBattery: main capacity/efficiency/location flags in primary UI;
    // all detailed timing/threshold/tariff fields in Advanced Fields.
    'ElectricBattery': [
      'type', 'Type',
      'capacity',
      'charge_discharge_efficiency_round_trip',
      'battery_location',
      'zoneId'
    ],
    // System: standard fields are element-level; Advanced Fields edit `extra_json` only.
    'System': ['type', 'Type', 'subcategory', 'system_preset', 'zoneId', 'parent_element'],
  };

  return baseFieldsMap[elementType] || [];
}

// Derive advanced-field keys from subschema, excluding base fields.
// TDD target: callers expect only properties valid for the element subtype and
// not present in the base field list.
export function getAdvancedFieldKeysForMode(
  useFHSSchema: boolean,
  elementType: string,
  subtype?: string,
): string[] {
  const subschema = getElementSubschemaForMode(useFHSSchema, elementType, subtype);
  const props = subschema?.properties ? Object.keys(subschema.properties) : [];
  const base = new Set(getBaseFieldsForElementType(elementType));
  return props.filter((k) => !base.has(k));
}

/** Core schema only; prefer {@link getAdvancedFieldKeysForMode} when UI follows FHS compliance. */
export function getAdvancedFieldKeys(elementType: string): string[] {
  return getAdvancedFieldKeysForMode(false, elementType, undefined);
}

/**
 * Extract the expected type(s) from a property schema.
 * Handles type arrays, anyOf, oneOf, and $ref patterns.
 */
function extractSchemaType(propertySchema: SchemaNode | null | undefined): string[] {
  if (!propertySchema) return [];

  // Direct type declaration
  if (propertySchema.type) {
    return Array.isArray(propertySchema.type) ? propertySchema.type : [propertySchema.type];
  }

  // Check anyOf/oneOf for type declarations
  const checkUnion = (union: SchemaNode[]): string[] => {
    const types: string[] = [];
    for (const item of union) {
      if (item && typeof item === 'object' && item.type) {
        const itemTypes = Array.isArray(item.type) ? item.type : [item.type];
        types.push(...itemTypes);
      }
    }
    return types;
  };

  if (Array.isArray(propertySchema.anyOf)) {
    const types = checkUnion(propertySchema.anyOf);
    if (types.length > 0) return types;
  }

  if (Array.isArray(propertySchema.oneOf)) {
    const types = checkUnion(propertySchema.oneOf);
    if (types.length > 0) return types;
  }

  return [];
}

/**
 * Coerce a value to match the expected schema type(s).
 * Only coerces when safe (e.g., "0.5" -> 0.5 for number type).
 */
function coerceValueToSchemaType(value: unknown, expectedTypes: string[]): unknown {
  // If value already matches one of the expected types, return as-is
  for (const expectedType of expectedTypes) {
    if (expectedType === 'number' && typeof value === 'number') return value;
    if (expectedType === 'integer' && typeof value === 'number' && Number.isInteger(value)) return value;
    if (expectedType === 'boolean' && typeof value === 'boolean') return value;
    if (expectedType === 'string' && typeof value === 'string') return value;
  }

  // Only coerce if value is a string and we have numeric/boolean types
  if (typeof value !== 'string') return value;

  for (const expectedType of expectedTypes) {
    if (expectedType === 'number') {
      // Coerce string numbers to numbers (e.g., "0.5" -> 0.5)
      const num = Number(value);
      if (!Number.isNaN(num) && /^\s*-?\d+(\.\d+)?([eE][+-]?\d+)?\s*$/.test(value.trim())) {
        return num;
      }
    }
    if (expectedType === 'integer') {
      // Coerce string integers to integers (e.g., "5" -> 5, "5.0" -> 5)
      const num = Number(value);
      if (!Number.isNaN(num) && Number.isInteger(num)) {
        // Accept both "5" and "5.0" formats - if it parses to an integer, it's valid
        // Check that the string represents a valid number (with optional decimal part that equals zero)
        const trimmed = value.trim();
        if (/^\s*-?\d+(\.0+)?\s*$/.test(trimmed)) {
          return num;
        }
      }
    }
    if (expectedType === 'boolean') {
      // Coerce string booleans to booleans
      const trimmed = value.trim().toLowerCase();
      if (trimmed === 'true') return true;
      if (trimmed === 'false') return false;
    }
  }

  // No coercion possible or value doesn't match expected types
  return value;
}

const TYPE_WORDS: Readonly<Record<string, string>> = {
  number: 'a number', integer: 'a whole number', string: 'text', boolean: 'yes or no', object: 'a group of values', array: 'a list',
};

/**
 * The schema errors in words, one per cause: a union's own "no branch matched" and a "null"
 * branch's type error only repeat the cause the other branches give. A branch of the value's own
 * type gives the cause (a number out of range): another branch's type error then says nothing more.
 */
function readableSchemaErrors(key: string, errors: readonly { keyword: string; params: Record<string, unknown>; message?: string }[]): string[] {
  const causes = errors.filter((e) => !['anyOf', 'oneOf'].includes(e.keyword) && !(e.keyword === 'type' && e.params.type === 'null'));
  const own = causes.filter((e) => e.keyword !== 'type');
  return [...new Set((own.length ? own : causes.length ? causes : errors).map((e) => readableSchemaError(key, e)))];
}

/** One schema error in words, with the fix: never the validator's own text. */
function readableSchemaError(key: string, error: { keyword: string; params: Record<string, unknown>; message?: string }): string {
  const p = error.params;
  switch (error.keyword) {
    case 'additionalProperties': return `'${String(p.additionalProperty)}' is not an input here. Remove it.`;
    case 'required': return `'${String(p.missingProperty)}' is missing. Add it.`;
    case 'enum': return `Choose one of: ${(p.allowedValues as unknown[]).map((v) => enumOptionLabel(key, String(v))).join(', ')}.`;
    case 'unevaluatedProperties': return `'${String(p.unevaluatedProperty)}' is not an input here. Remove it.`;
    case 'type': return `Enter ${String(p.type).split(',').map((t) => TYPE_WORDS[t] ?? t).join(' or ')}.`;
    case 'minimum': case 'exclusiveMinimum': case 'maximum': case 'exclusiveMaximum': {
      if (p.comparison === '<=' && typeof p.limit === 'number') return atMostMessage(key, p.limit);
      const words = { '>=': 'at least', '>': 'more than', '<': 'less than' } as Record<string, string>;
      return `Enter a value of ${words[String(p.comparison)] ?? String(p.comparison)} ${String(p.limit)}.`;
    }
    default: return error.message ? `This value is not accepted: it ${error.message}.` : 'This value is not accepted.';
  }
}

/**
 * Compile-and-validate core, shared by the direct `subschema.properties[key]` lookup and by
 * the System wrapper descent ({@link validateSystemSubtypePropertyValue}). One compile path and
 * one coercion path: whichever lookup found `propertySchema`, the value is coerced against
 * that node's declared type and checked against that node alone.
 *
 * Callers own the "only validate when value is set" early return.
 */
export function validateValueAgainstPropertyNode(
  rootSchema: SchemaNode,
  declaredSchema: SchemaNode,
  elementType: string,
  key: string,
  value: unknown
): { valid: boolean; errors?: string[] } {
  const propertySchema = TARGET_ROUNDED_KEYS.has(key) ? asNumberNode(declaredSchema) : declaredSchema;
  try {
    const ajv = getAjvInstance();

    // Coerce value to match schema type before validation
    const expectedTypes = extractSchemaType(propertySchema);
    const coercedValue = expectedTypes.length > 0 ? coerceValueToSchemaType(value, expectedTypes) : value;

    const dbg = getSchemaDebug();
    if (dbg) dbgCalls++;
    // Use a stable wrapper key ("v") so caching doesn't depend on the original property name.
    // We validate { v: value } against { properties: { v: <propertySchema> } }.
    const isFhsRoot = rootSchema === fhsSchemaObj;
    const cache = isFhsRoot ? compiledPropValidatorFhs : compiledPropValidatorCore;
    let validate = (propertySchema && typeof propertySchema === 'object') ? cache.get(propertySchema as object) : undefined;
    if (!validate) {
      const defsKey: object = isRecord(rootSchema.$defs) ? rootSchema.$defs : rootSchema;
      let byText = compiledPropValidatorByText.get(defsKey);
      if (!byText) {
        byText = new Map();
        compiledPropValidatorByText.set(defsKey, byText);
      }
      const text = JSON.stringify(propertySchema);
      validate = byText.get(text);
      if (!validate) {
        // Build a minimal schema for just this property. Include $defs so $ref can resolve.
        const minimal = {
          type: 'object',
          properties: { v: propertySchema },
          required: [],
          $defs: rootSchema.$defs,
        };
        let t0 = 0;
        if (dbg) t0 = performance.now();
        validate = ajv.compile(minimal);
        byText.set(text, validate);
        if (dbg) {
          dbgCompileCalls++;
          dbgCompileMs += (performance.now() - t0);
        }
      }
      if (propertySchema && typeof propertySchema === 'object') {
        cache.set(propertySchema as object, validate);
      }
    }
    if (dbg) {
      const every = dbg.logEvery ?? 200;
      if (dbgCompileCalls % every === 0) {
        const schemaId = (propertySchema && typeof propertySchema === 'object') ? getDbgId(propertySchema as object) : -1;
        // Keep logs small; the goal is to confirm compile churn, not spam.
        console.info('[SchemaCache][debug] ajv.compile churn', {
          calls: dbgCalls,
          compileCalls: dbgCompileCalls,
          compileMs: Math.round(dbgCompileMs),
          last: { elementType, key, schemaId },
        });
      }
    }
    const ok = validate({ v: coercedValue });
    if (ok) return { valid: true };
    const errs = readableSchemaErrors(key, validate.errors || []);
    return { valid: false, errors: errs };
  } catch (e) {
    console.error('[schemaCache] Value check failed:', e);
    return { valid: false, errors: ['Vulcan could not check this value. Reload the page, then try again.'] };
  }
}

function validatePropertyValueAgainstSchemaRoot(
  rootSchema: SchemaNode | null,
  subschema: SchemaNode | null,
  elementType: string,
  key: string,
  value: unknown
): { valid: boolean; errors?: string[] } {
  // Only validate when value is set (undefined, null, '' => valid)
  if (value === undefined || value === null || value === '') {
    return { valid: true };
  }
  if (!rootSchema || !subschema || !subschema.properties || !subschema.properties[key]) {
    return { valid: true };
  }
  return validateValueAgainstPropertyNode(rootSchema, subschema.properties[key], elementType, key, value);
}

/**
 * `resolveFhsElementSubschemaFromRoot` / `resolveCoreElementSubschemaFromRoot` deliberately hand
 * back System rows as a WRAPPER — `{ type:'object', properties: { [subtype]: inner } }` — because
 * System `extra_json` is shaped `{ HeatSourceWet: { … } }` and the Advanced Fields walk depends on
 * that shape. So `subschema.properties[key]` can never see a System leaf, and per-property
 * validation has to descend one level first. Normalise `inner` the way the walk does:
 *
 *  - follow the `$ref` CHAIN (Core routes several subtype nodes through `$defs`). No published
 *    subtype node is a `$ref` today, so the hop is inert — but `resolveRefNode` stops after one
 *    hop, and a chained ref would come back still carrying `$ref` with `properties` undefined,
 *    which reads as "nothing to validate" and would drop coverage SILENTLY. `resolveRefChain`
 *    is cycle-guarded and costs nothing on the non-ref shapes we actually have;
 *  - see THROUGH a nullable/combinator wrapper — Core publishes `HeatSourceWet` and
 *    `SpaceCoolSystem` as `anyOf: [ { type:'object', additionalProperties: … }, { type:'null' } ]`;
 *  - on FHS, flatten `allOf` / `if` / `then` so conditional leaves are reachable.
 *
 * The flatten runs WITHOUT instance data: per `flattenIfThenAllOfProperties`, that merges only the
 * unconditional `allOf` entries and skips every `if`-guarded branch. That is the deliberate choice —
 * validation holds only `(subtype, key)`, so it cannot tell which conditional branch the row's plant
 * actually satisfies, and merging a branch we cannot check would validate a leaf against a schema
 * from a non-matching variant (a false error on a legitimate value). Passing `{}` instead would be
 * worse: `jsonSchemaIfMatches` fails every `properties`-keyed `if` against an empty instance, so `{}`
 * would silently select the `else` arms.
 */
function normalizeSystemSubtypeNode(
  rootSchema: SchemaNode,
  inner: unknown,
  isFhsRoot: boolean,
): SchemaNode | null {
  if (!isSchemaNode(inner)) return null;
  const cache = isFhsRoot ? normalizedSystemSubtypeNodesFhs : normalizedSystemSubtypeNodesCore;
  const cached = cache.get(inner);
  if (cached !== undefined) return cached;

  let node = resolveRefChain(rootSchema, inner);
  if (node && !node.properties && !node.additionalProperties) {
    const branches = [
      ...(Array.isArray(node.anyOf) ? node.anyOf : []),
      ...(Array.isArray(node.oneOf) ? node.oneOf : []),
    ];
    for (const branch of branches) {
      const resolved = resolveRefChain(rootSchema, branch);
      if (resolved && (resolved.properties || resolved.additionalProperties)) {
        node = resolved;
        break;
      }
    }
  }
  if (node && isFhsRoot && (Array.isArray(node.allOf) || (node.if && (node.then || node.else)))) {
    node = asSchemaNode(flattenIfThenAllOfProperties(node, undefined, rootSchema)) ?? node;
  }

  cache.set(inner, node);
  return node;
}

/**
 * Per-property validation for a System Advanced Field, which the direct
 * `subschema.properties[key]` lookup structurally cannot reach (see
 * {@link normalizeSystemSubtypeNode}). Returns `null` for "no verdict — fall through to the
 * caller's existing path", so this only ever adds coverage.
 *
 * NON-GOAL (deliberate, not an oversight) — the gap is DEPTH, not dictionaries. A verdict is
 * reached only for rows exactly ONE segment below the subtype; anything deeper is absent from the
 * descended `properties` and stays `{ valid: true }`, exactly as before. The dictionary subtypes
 * (`HeatSourceWet`, `SpaceCoolSystem`, `SpaceHeatSystem`, `WWHRS`, Core `HotWaterSource` — the
 * `additionalProperties` plant maps) are the most prominent members of that set, because EVERY row
 * under them is depth ≥ 2, but they are not the whole of it: properties-carrying subtypes leak the
 * same way one level down. Measured on the published schemas: FHS
 * `InfiltrationVentilation.Leaks.test_pressure` (declared `enum: ["Standard","Pulse test only"]`)
 * still accepts the Core-shaped value `50`, and every FHS `HotWaterSource."hw cylinder".*` row is
 * likewise unvalidated.
 *
 * The cause is the argument list: with only `(subtype, key)` we cannot tell whether `key` is a
 * plant NAME (value = the whole plant blob) or a LEAF inside some plant, and validating a leaf
 * against the plant-object schema would raise a false error on live FHS `HeatSourceWet` rows.
 * The follow-up is to pass the row's full path (or its already-resolved schema node) down from the
 * controls, which removes the ambiguity; until then this stays a gap.
 *
 * Live reach, therefore: the direct leaves of `InfiltrationVentilation` and `HotWaterDemand` —
 * which is exactly where the recorded `'[]'` incident class lived (`MechanicalVentilation`,
 * `Bath` / `Other` / `Shower`) — plus FHS `HotWaterSource."hw cylinder"` validated as a whole blob,
 * though the Advanced Fields walk recurses past `hw cylinder` so that row is never emitted.
 */
function validateSystemSubtypePropertyValue(
  rootSchema: SchemaNode | null,
  subschema: SchemaNode | null,
  elementType: string,
  subtype: string | undefined,
  key: string,
  value: unknown,
  isFhsRoot: boolean,
): { valid: boolean; errors?: string[] } | null {
  if (elementType !== 'System' || !subtype) return null;
  // Only validate when value is set (undefined, null, '' => valid) — the callers' own early
  // returns already say so, so fall through rather than answering here.
  if (value === undefined || value === null || value === '') return null;
  if (!rootSchema || !subschema?.properties) return null;
  if (subschema.properties[key]) return null; // direct hit: the normal path owns it

  const node = normalizeSystemSubtypeNode(rootSchema, subschema.properties[subtype], isFhsRoot);
  const propertySchema = node?.properties?.[key];
  if (!propertySchema) return null;
  return validateValueAgainstPropertyNode(rootSchema, propertySchema, elementType, key, value);
}

// Placeholder: per-field validation (to be implemented)
// Current behavior: always returns valid=true. Tests assert invalid cases
// to drive implementation.
export function validatePropertyValue(elementType: string, key: string, value: unknown): { valid: boolean; errors?: string[] } {
  // Only validate when value is set (undefined, null, '' => valid)
  if (value === undefined || value === null || value === '') {
    return { valid: true };
  }
  const root = getSchemaObject();
  const subschema = getSubschemaForElementType(elementType);
  if (!root || !subschema || !subschema.properties || !subschema.properties[key]) {
    // Fallback heuristic for common numeric properties when schema is unavailable in tests
    const numericFallbacks: Record<string, Set<string>> = {
      'BuildingElementOpaque': new Set(['u_value', 'areal_heat_capacity', 'g_value']),
      'BuildingElementTransparent': new Set(['g_value']),
      'BuildingElementGround': new Set(['height_upper_surface']),
      'MechanicalVentilation': new Set(['SFP'])
    };
    const nums = numericFallbacks[elementType];
    if (nums && nums.has(key)) {
      if (typeof value === 'number' && !Number.isNaN(value)) return { valid: true };
      if (typeof value === 'string') {
        const n = Number(value);
        if (!Number.isNaN(n) && /^\s*-?\d+(\.\d+)?\s*$/.test(value)) return { valid: true };
      }
      return { valid: false, errors: ['Enter a number.'] };
    }
    return { valid: true };
  }
  try {
    ensureRootSchema(root);
    return validatePropertyValueAgainstSchemaRoot(root, subschema, elementType, key, value);
  } catch (e) {
    console.error('[schemaCache] Value check failed:', e);
    return { valid: false, errors: ['Vulcan could not check this value. Reload the page, then try again.'] };
  }
}

export function validatePropertyValueForMode(
  useFHSSchema: boolean,
  elementType: string,
  subtype: string | undefined,
  key: string,
  value: unknown
): { valid: boolean; errors?: string[] } {
  if (!useFHSSchema) {
    const root = getSchemaObject();
    const subschema = getElementSubschemaForMode(false, elementType, subtype);
    // A System row's leaves sit one level down, under the `{ [subtype]: inner }` wrapper the
    // resolver returns; without this descent every System Advanced Field falls through to
    // `validatePropertyValue`, which finds nothing either and accepts any JSON shape. The helper
    // self-guards (non-System, direct hit, unset value => no verdict), so both arms call it the
    // same way, unconditionally, ahead of their existing path.
    const viaSubtype = validateSystemSubtypePropertyValue(
      root, subschema, elementType, subtype, key, value, false,
    );
    if (viaSubtype) return viaSubtype;
    if (!root || !subschema || !subschema.properties || !subschema.properties[key]) {
      return validatePropertyValue(elementType, key, value);
    }
    try {
      ensureRootSchema(root);
      return validatePropertyValueAgainstSchemaRoot(root, subschema, elementType, key, value);
    } catch (e) {
      console.error('[schemaCache] Value check failed:', e);
    return { valid: false, errors: ['Vulcan could not check this value. Reload the page, then try again.'] };
    }
  }

  const root = getFHSSchemaObject();
  const subschema = getElementSubschemaForMode(true, elementType, subtype);
  // Same descent, same shape, on FHS: `validatePropertyValueAgainstSchemaRoot`'s
  // `!subschema.properties[key]` early return is what silently accepted every System value here.
  const viaSubtype = validateSystemSubtypePropertyValue(
    root, subschema, elementType, subtype, key, value, true,
  );
  if (viaSubtype) return viaSubtype;
  return validatePropertyValueAgainstSchemaRoot(root, subschema, elementType, key, value);
}

// FHS-aware per-field validation. This mirrors validatePropertyValue() but uses
// the FHS schema cache + FHS subschema resolution (so min/max constraints match
// what the converter enforces for an FHS target).
export function validatePropertyValueFHS(
  elementType: string,
  subtype: string | undefined,
  key: string,
  value: unknown
): { valid: boolean; errors?: string[] } {
  // Only validate when value is set (undefined, null, '' => valid)
  if (value === undefined || value === null || value === '') {
    return { valid: true };
  }
  return validatePropertyValueForMode(true, elementType, subtype, key, value);
}

// -------- Schema-driven numeric coercion helpers (strictest typing across Core/FHS) --------

type NumericKind = 'integer' | 'number';

// Cache: elementType|subtype -> Set of keys that should be treated as integers (strictest-of-both).
const strictestIntegerKeysCache = new Map<string, Set<string>>();

function schemaKeyForCache(elementType: string, subtype?: string): string {
  return `${elementType}::${subtype ?? ''}`;
}

function isNumericKindInSchema(fieldSchema: SchemaNode | null | undefined, kind: NumericKind): boolean {
  if (!fieldSchema) return false;

  const t = fieldSchema.type;
  if (t === kind) return true;
  if (Array.isArray(t) && t.includes(kind)) return true;

  // Common patterns in these schemas: anyOf / oneOf include { type: <kind> } alongside null etc.
  const anyOf = fieldSchema.anyOf;
  if (Array.isArray(anyOf) && anyOf.some((s) => isNumericKindInSchema(s, kind))) return true;
  const oneOf = fieldSchema.oneOf;
  if (Array.isArray(oneOf) && oneOf.some((s) => isNumericKindInSchema(s, kind))) return true;

  return false;
}

function collectIntegerKeysFromSubschema(subschema: SchemaNode | null): Set<string> {
  const out = new Set<string>();
  const props = subschema?.properties;
  if (!props || typeof props !== 'object') return out;
  for (const [k, v] of Object.entries(props)) {
    if (isNumericKindInSchema(v, 'integer')) out.add(k);
  }
  return out;
}

/**
 * Integer in a target's schema, but a number in another's: the editor keeps the drawn value and
 * the converter rounds it for the target that needs it (HEM:FHS `orientation360`, builder.rs
 * `orientation_for_target`). The editor's coercion and its FHS value check leave these keys alone.
 */
const TARGET_ROUNDED_KEYS: ReadonlySet<string> = new Set(['orientation360']);

const numberNodes = new WeakMap<SchemaNode, SchemaNode>();

/** An integer node as a number node with the same limits (TARGET_ROUNDED_KEYS); one object per node, so its compiled check is kept. */
function asNumberNode(node: SchemaNode): SchemaNode {
  if (node.type !== 'integer') return node;
  let relaxed = numberNodes.get(node);
  if (!relaxed) {
    relaxed = { ...node, type: 'number' };
    numberNodes.set(node, relaxed);
  }
  return relaxed;
}

function fallbackIntegerKeys(elementType: string): Set<string> {
  // Fallback when schema isn't loaded (e.g. tests or early startup).
  // Keep this minimal and focused on known "integer-ish" fields that frequently cause UX issues.
  //
  // `pitch` is deliberately NOT listed here for any element type: every target's schema
  // declares it `"type": "number"` (fractional degrees, e.g. 22.5°), and the converter sends it
  // as it is. Forcing it to integer here overrode
  // both loaded schemas unconditionally (see the merge below) and silently rounded a typed
  // 22.5° to 23° on every addElement/updateElement/CSV load. `orientation360` is not listed for
  // the same reason (TARGET_ROUNDED_KEYS).
  const map: Record<string, string[]> = {
    BuildingElementOpaque: [],
    BuildingElementTransparent: [],
    BuildingElementGround: [],
    BuildingElementAdjacentConditionedSpace: [],
    BuildingElementAdjacentUnconditionedSpace_Simple: [],
    BuildingElementPartyWall: [],
    ContextShading: ['start_angle', 'end_angle'],
    OnSiteGeneration: [],
    Lighting: ['count'],
    Vents: [],
  };
  return new Set<string>(map[elementType] || []);
}

/**
 * Returns the set of property keys that should be treated as integers for a given element type/subtype.
 * "Strictest" means: if either Core OR FHS schema declares the property as integer, we treat it as integer.
 *
 * This supports approach (A): strict numeric typing, while still validating required fields against the
 * selected schema (Core/FHS) elsewhere.
 */
export function getStrictestIntegerKeysForElementType(elementType: string, subtype?: string): Set<string> {
  const cacheKey = schemaKeyForCache(elementType, subtype);
  const cached = strictestIntegerKeysCache.get(cacheKey);
  if (cached) return cached;

  // If neither schema is loaded, fall back to a conservative hardcoded list.
  const coreRoot = getSchemaObject();
  const fhsRoot = getFHSSchemaObject();
  if (!coreRoot && !fhsRoot) {
    const fb = fallbackIntegerKeys(elementType);
    strictestIntegerKeysCache.set(cacheKey, fb);
    return fb;
  }

  const coreSub = getSubschemaForElementType(elementType, subtype);
  const fhsSub = getFHSSubschemaForElementType(elementType, subtype);

  const coreInts = collectIntegerKeysFromSubschema(coreSub);
  const fhsInts = collectIntegerKeysFromSubschema(fhsSub);

  // strictest-of-both: integer wins.
  const out = new Set<string>([...coreInts, ...fhsInts]);

  // Merge fallback as a safety net for partially-loaded schemas.
  for (const k of fallbackIntegerKeys(elementType)) out.add(k);
  for (const k of TARGET_ROUNDED_KEYS) out.delete(k);

  strictestIntegerKeysCache.set(cacheKey, out);
  return out;
}

export type TargetFieldAvailability = 'available' | 'absent' | 'unknown';

/**
 * False only when the target's resolved schema for the element type lists fields and this is not
 * one: a HEM:EPC battery is a HEM Database product, which states its own capacity and efficiency.
 */
export function elementSchemaTakesField(port: GeometrySchemaPort, elementType: string, key: string): boolean {
  if (port.availability !== 'available') return true;
  const properties = port.getElementSubschema(targetSchemaMode(port), elementType)?.properties;
  return !isRecord(properties) || Object.keys(properties).length === 0 || key in properties;
}

/**
 * Whether the target the port follows takes a field on an element type, by its schema; undefined while that schema is
 * not loaded. For a check that must not guess (open's element columns); elementSchemaTakesField answers yes instead.
 */
export function targetTakesElementField(port: GeometrySchemaPort, elementType: string, key: string): boolean | undefined {
  const mode = targetSchemaMode(port);
  if (!port.getRootSchema(mode)) return undefined;
  const properties = port.getElementSubschema(mode, elementType)?.properties;
  return isRecord(properties) && key in properties;
}

function schemaNodeAcceptsNumber(node: unknown, root: unknown): boolean {
  if (!isRecord(node)) return false;
  const resolved = dereferenceSchemaNodeInRoot(node, root) as Record<string, unknown>;
  if ([resolved.type].flat().some((type) => type === 'number' || type === 'integer')) return true;
  return [resolved.anyOf, resolved.oneOf].some((list) => Array.isArray(list) && list.some((branch) => schemaNodeAcceptsNumber(branch, root)));
}

/**
 * Types with no schema section of their own, so the target schema cannot rule them out:
 * context shading and MVHR terminals convert into other sections, and a System's section is its subtype.
 */
const TYPES_WITHOUT_OWN_SCHEMA_SECTION: ReadonlySet<string> = new Set(['ContextShading', 'MechanicalVentilationTerminal', 'System']);

export type ElementTypeAvailability =
  | { available: true }
  | { available: false; reason: string }
  /** The target schema is not loaded, so whether the target takes the type is unknown. */
  | { available: false; pending: true };

/**
 * Whether the selected target takes this element type: its schema has the section and the host's
 * rules do not exclude it. Until the schema loads the answer is pending, not available.
 */
export function elementTypeAvailability(
  port: GeometrySchemaPort,
  elementType: string,
  unsupported: readonly UnsupportedChoice[],
): ElementTypeAvailability {
  // The converter's list of the element types the target does not take (`unsupported.rs`).
  const excluded = excludedElementTypes(unsupported)[elementType];
  if (excluded) return { available: false, reason: excluded.reason };
  if (port.availability !== 'available' || TYPES_WITHOUT_OWN_SCHEMA_SECTION.has(elementType)) return { available: true };
  const mode = targetSchemaMode(port);
  if (!port.getRootSchema(mode)) return { available: false, pending: true };
  if (port.getElementSubschema(mode, elementType)) return { available: true };
  return { available: false, reason: "The selected target's input has no section for this element type." };
}

/** Whether to offer a single simplified ψ total: the schema accepts one. */
export function simplifiedThermalBridgingOffered(port: GeometrySchemaPort, mode: GeometrySchemaMode): boolean {
  if (port.availability !== 'available') return true;
  return thermalBridgingAcceptsTotal(port.getRootSchema(mode));
}

/** False when the target's zone schema takes `ThermalBridging` only as records. No schema says nothing, so true. */
export function thermalBridgingAcceptsTotal(root: unknown): boolean {
  if (!isRecord(root)) return true;
  const zones = findFieldInSchemaBranches(root, 'Zone', root);
  const zone = isRecord(zones) ? resolvedInRoot(zones, root) : undefined;
  const field = zone ? findFieldInSchemaBranches(zone.additionalProperties, 'ThermalBridging', root) : undefined;
  return field === undefined || schemaNodeAcceptsNumber(field, root);
}

const resolvedInRoot = (node: Record<string, unknown>, root: unknown) =>
  sharedDereferencedNodeInRoot(node, root) as Record<string, unknown>;

function findFieldInSchemaBranches(node: unknown, key: string, root: unknown): unknown {
  if (!isRecord(node)) return undefined;
  const resolved = resolvedInRoot(node, root);
  const properties = isRecord(resolved.properties) ? resolved.properties : {};
  if (properties[key] !== undefined && !isForbiddenSchemaNode(properties[key])) return properties[key];
  const branches = [resolved.then, resolved.else, ...[resolved.allOf, resolved.anyOf, resolved.oneOf].flatMap((list) => (Array.isArray(list) ? list : []))];
  for (const branch of branches) {
    const found = findFieldInSchemaBranches(branch, key, root);
    if (found !== undefined) return found;
  }
  return undefined;
}

/**
 * Whether a root-path field can exist on the selected target, with no element data. A field is
 * `absent` only when an FHS-profile schema is loaded and lacks it; no schema or a Core schema
 * is `unknown`, so callers keep their existing behaviour.
 */
export function targetFieldAvailability(root: unknown, path: readonly string[]): TargetFieldAvailability {
  if (!isRecord(root) || !isRecord(root.properties) || !isRecord(root.properties.General)) return 'unknown';
  return targetFieldNode(root, path) === undefined ? 'absent' : 'available';
}

function targetFieldNode(root: unknown, path: readonly string[]): unknown {
  let node: unknown = root;
  for (const key of path) {
    node = findFieldInSchemaBranches(node, key, root);
    if (node === undefined) return undefined;
  }
  return node;
}

/** The string values the target's schema lists for a root-path field; undefined when it lists none or no schema is loaded. */
export function targetFieldEnum(root: unknown, path: readonly string[]): string[] | undefined {
  if (targetFieldAvailability(root, path) !== 'available') return undefined;
  const node = dereferenceSchemaNodeInRoot(targetFieldNode(root, path) as SchemaNode, root);
  return isRecord(node) && Array.isArray(node.enum) ? node.enum.filter((value): value is string => typeof value === 'string') : undefined;
}

/** The numeric limits the target's schema states for a root-path field; undefined when it states none or no schema is loaded. */
export function targetFieldRange(root: unknown, path: readonly string[]): Range | undefined {
  if (targetFieldAvailability(root, path) !== 'available') return undefined;
  const node = dereferenceSchemaNodeInRoot(targetFieldNode(root, path) as SchemaNode, root);
  if (!isRecord(node)) return undefined;
  const limit = (key: string) => (typeof node[key] === 'number' ? node[key] as number : undefined);
  const min = limit('exclusiveMinimum') ?? limit('minimum');
  const max = limit('exclusiveMaximum') ?? limit('maximum');
  if (min === undefined && max === undefined) return undefined;
  return { min, max, minExclusive: limit('exclusiveMinimum') !== undefined, maxExclusive: limit('exclusiveMaximum') !== undefined };
}

/** False when the target's schema (as {@link targetFieldAvailability} reads it) lacks the field or rejects the value. */
export function targetFieldAccepts(root: unknown, path: readonly string[], value: unknown): boolean {
  if (targetFieldAvailability(root, path) === 'unknown') return true;
  const node = targetFieldNode(root, path);
  return isSchemaNode(node) && validateValueAgainstPropertyNode(root as SchemaNode, node, 'Metadata', path.join('.'), value).valid;
}

/** A schema node's own kind (a boolean, a list) with each `$ref` and `anyOf`/`oneOf` branch resolved; null when it says none. */
function nodeKind(root: SchemaNode, value: unknown, depth = 0): MissingFieldKind | null {
  const node = resolveRefChain(root, value);
  if (!node || depth > 4) return null;
  if (node.type === 'boolean') return 'yesNo';
  // A list, or one branch of a union picked by this field (the core schema's `floor_type`).
  if (Array.isArray(node.enum) || typeof node.const === 'string') return 'choice';
  for (const branch of [...(Array.isArray(node.anyOf) ? node.anyOf : []), ...(Array.isArray(node.oneOf) ? node.oneOf : [])]) {
    const kind = nodeKind(root, branch, depth + 1);
    if (kind) return kind;
  }
  return null;
}

/** Each declaration of a field named `key` in `root` (arrays walked; an `if` or `not` tests, so it declares nothing). */
function fieldDeclarations(root: SchemaNode, key: string): unknown[] {
  const found: unknown[] = [];
  const seen = new Set<unknown>();
  const stack: unknown[] = [root];
  while (stack.length) {
    const node = stack.pop();
    if (!node || typeof node !== 'object' || seen.has(node)) continue;
    seen.add(node);
    if (Array.isArray(node)) { stack.push(...node); continue; }
    const record = node as Record<string, unknown>;
    if (isRecord(record.properties) && record.properties[key] !== undefined) found.push(record.properties[key]);
    for (const [name, value] of Object.entries(record)) if (name !== 'if' && name !== 'not') stack.push(value);
  }
  return found;
}

/** A field's kind from its declarations in a loaded schema, per schema object (a new or test schema starts again). */
const kindsByRoot = new WeakMap<SchemaNode, Map<string, MissingFieldKind | null>>();
function declaredKind(root: SchemaNode, key: string): MissingFieldKind | null {
  let kinds = kindsByRoot.get(root);
  if (!kinds) kindsByRoot.set(root, (kinds = new Map()));
  if (!kinds.has(key)) {
    const declarations = fieldDeclarations(root, key);
    const kind = declarations.map((node) => nodeKind(root, node)).find((k) => k !== null);
    // Declarations that name no kind leave it to the field table (`missingFieldKindOf`), which says 'value' by default.
    kinds.set(key, kind ?? null);
  }
  return kinds.get(key)!;
}

/**
 * How a missing field is asked for ("Enter the …", "Choose the …", yes or no), from the schema of the target's mode
 * (HEM:EPC reads the core schema, FHS targets the FHS one): the element's own property where the caller has it, which
 * decides; else the field's declarations in that schema. The editor's checks and the live check's items both ask here,
 * so one field reads the same on the form and in the run blockers list. With no schema loaded, the field table
 * says so (`missingFieldKindOf`).
 */
export function missingFieldKindFor(key: string | undefined, mode: GeometrySchemaMode, fieldSchema?: unknown): MissingFieldKind {
  const root = getSchemaObjectForMode(mode === 'fhs');
  if (!root) return missingFieldKindOf(key, fieldSchema);
  // A node with no kind (an object, a name) is asked as the form asks it: the field table says when from a list.
  if (fieldSchema !== undefined) return nodeKind(root, fieldSchema) ?? missingFieldKindOf(key, undefined);
  return (key ? declaredKind(root, key) : null) ?? missingFieldKindOf(key, undefined);
}

// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * JsonForms does not apply `allOf` / `if` / `then` for editing. We flatten matching branches
 * into `properties` so controls enumerate. Branches must match **instance data** (e.g.
 * `type: "Boiler"`) so we do not merge HeatPump-only fields onto a boiler plant.
 */

import { dereferenceSchemaNodeInRoot } from './subschemaCache';
import { isRecord, readRecord } from './jsonTypes';
import { isBareNullSchema, isForbiddenSchemaNode, unwrapNullableSchema } from './schemaShape';
import type { TargetSystemDefaults } from '../types/buildErrors';

/** Marks the keys a flatten removed as forbidden, so edits can tell forbidden from not applicable. */
const FORBIDDEN_KEYS = 'x-vulcan-forbidden-keys';

function cloneForFlatten<T>(obj: T): T {
  try {
    if (typeof structuredClone === 'function') return structuredClone(obj);
  } catch {
    /* fall through */
  }
  return JSON.parse(JSON.stringify(obj)) as T;
}

/**
 * Match JSON Schema `if` against instance data, for the subset FHS uses. Every keyword must hold.
 * An absent discriminator means not matched, unlike JSON Schema where `properties` passes vacuously.
 */
export function jsonSchemaIfMatches(ifSchema: unknown, data: unknown, root?: unknown): boolean {
  if (!isRecord(ifSchema)) return true;
  const s = root && typeof ifSchema.$ref === 'string' ? readRecord(dereferenceSchemaNodeInRoot(ifSchema, root)) : ifSchema;
  if (Array.isArray(s.required)
    && !(isRecord(data) && s.required.every((key) => typeof key === 'string' && data[key] != null))) return false;
  if ('not' in s && jsonSchemaIfMatches(s.not, data, root)) return false;
  if (Array.isArray(s.allOf) && !s.allOf.every((x) => jsonSchemaIfMatches(x, data, root))) return false;
  if (Array.isArray(s.anyOf) && !s.anyOf.some((x) => jsonSchemaIfMatches(x, data, root))) return false;
  if (Array.isArray(s.oneOf) && !s.oneOf.some((x) => jsonSchemaIfMatches(x, data, root))) return false;
  if (isRecord(s.contains) && !(Array.isArray(data) && data.some((item) => jsonSchemaIfMatches(s.contains, item, root)))) return false;
  if (isRecord(s.additionalProperties) && isRecord(data)
    && !Object.values(data).every((value) => jsonSchemaIfMatches(s.additionalProperties, value, root))) return false;
  if (isRecord(s.properties) && !dataMatchesPropertiesKeyword(data, s.properties, root)) return false;
  return true;
}

function dataMatchesPropertiesKeyword(data: unknown, props: Record<string, unknown>, root?: unknown): boolean {
  if (!isRecord(data)) return false;
  // An absent boolean is false: a9 `tank_is_integral` defaults that way, and its condition says so.
  return Object.entries(props).every(([key, sub]) => (key in data ? valueMatchesSchemaKeyword(data[key], sub, root) : isRecord(sub) && sub.const === false));
}

function valueMatchesSchemaKeyword(value: unknown, sub: unknown, root?: unknown): boolean {
  if (!isRecord(sub)) return true;
  if ('const' in sub) return value === sub.const;
  if (Array.isArray(sub.enum)) return sub.enum.includes(value);
  if (sub.type === 'boolean') return typeof value === 'boolean';
  if (sub.type === 'number' || sub.type === 'integer') return typeof value === 'number';
  if (sub.type === 'string') return typeof value === 'string';
  return jsonSchemaIfMatches(sub, value, root);
}

/** Keys a branch matching `data` forbids, whether or not the base `properties` declares them. */
export function forbiddenFieldKeys(subschema: unknown, data: unknown, root?: unknown): string[] {
  const forbidden = readRecord(flattenIfThenAllOfProperties(subschema, data, root))[FORBIDDEN_KEYS];
  return Array.isArray(forbidden) ? forbidden as string[] : [];
}

/** Keys this edit forbids that were allowed before it. A value forbidden from the start stays. */
export function newlyForbiddenFieldKeys(subschema: unknown, before: unknown, after: unknown, root?: unknown): string[] {
  const was = new Set(forbiddenFieldKeys(subschema, before, root));
  return forbiddenFieldKeys(subschema, after, root).filter((key) => !was.has(key));
}

/** {@link forbiddenFieldKeys} for one plant of an expanded System subtype map. */
export function forbiddenPlantKeys(subschema: unknown, subtype: string, plantName: string, plant: unknown, root?: unknown, existingBuilding = false, hiuIsHeatNetwork = false): string[] {
  const node = readRecord(readRecord(readRecord(readRecord(subschema).properties)[subtype]).properties)[plantName];
  const instance = plantInstanceForFlatten(subtype, plant, hiuIsHeatNetwork);
  return forbiddenFieldKeys(plantVariantForFlatten(node, plant, instance, root, existingBuilding), instance, root);
}

function isOptionalNestedObjectSchema(sch: unknown): boolean {
  if (!sch || typeof sch !== 'object' || Array.isArray(sch)) return false;
  const s = sch as Record<string, unknown>;
  const t = s.type;
  const isObj = t === 'object' || (Array.isArray(t) && (t as string[]).includes('object'));
  if (!isObj) return false;
  if (!s.properties || typeof s.properties !== 'object' || Array.isArray(s.properties)) return false;
  return true;
}

/**
 * Drop object-typed properties that are absent from `instance` and not listed in the node's `required`
 * (e.g. FHS HeatPump `BufferTank` when the plant JSON omits it). Required keys stay so editors still show them.
 */
export function omitAbsentOptionalObjectPropertiesFromSchema(node: unknown, instance: unknown): unknown {
  if (node == null || typeof node !== 'object' || Array.isArray(node)) return node;
  const n = node as Record<string, unknown>;
  const req = new Set(
    Array.isArray(n.required) ? (n.required as unknown[]).filter((x): x is string => typeof x === 'string') : [],
  );
  if (!n.properties || typeof n.properties !== 'object' || Array.isArray(n.properties)) return node;
  if (!instance || typeof instance !== 'object' || Array.isArray(instance)) return node;
  const inst = instance as Record<string, unknown>;
  const props = { ...(n.properties as Record<string, unknown>) };

  for (const [key, sch] of Object.entries(props)) {
    if (!(key in inst)) {
      if (!req.has(key) && isOptionalNestedObjectSchema(sch)) {
        delete props[key];
      }
      continue;
    }
    const childInst = inst[key];
    if (
      sch &&
      typeof sch === 'object' &&
      !Array.isArray(sch) &&
      childInst &&
      typeof childInst === 'object' &&
      !Array.isArray(childInst)
    ) {
      props[key] = omitAbsentOptionalObjectPropertiesFromSchema(sch, childInst);
    }
  }
  return { ...n, properties: props };
}

/** Exactly `{not: {type: 'null'}}`. */
function isNotNullOnly(node: unknown): boolean {
  if (!isRecord(node) || Object.keys(node).length !== 1 || !isRecord(node.not)) return false;
  return node.not.type === 'null' && Object.keys(node.not).length === 1;
}

function mergeAllOfListIntoMerged(
  merged: Record<string, unknown>,
  allOf: unknown[],
  instanceData: unknown,
  fullRoot?: unknown,
  required: Set<string> = new Set(),
): void {
  for (const branch of allOf) {
    if (!branch || typeof branch !== 'object' || Array.isArray(branch)) continue;
    const b = branch as Record<string, unknown>;
    if (b.if && (b.then || b.else)) {
      if (instanceData === undefined) continue;
      const match = jsonSchemaIfMatches(b.if, instanceData, fullRoot);
      if (match && b.then && typeof b.then === 'object' && !Array.isArray(b.then)) {
        mergeThenSchemaInto(merged, b.then as Record<string, unknown>, instanceData, fullRoot, required);
      } else if (!match && b.else && typeof b.else === 'object' && !Array.isArray(b.else)) {
        mergeThenSchemaInto(merged, b.else as Record<string, unknown>, instanceData, fullRoot, required);
      }
    } else if (!b.if && b.properties && typeof b.properties === 'object' && !Array.isArray(b.properties)) {
      mergeThenSchemaInto(merged, b, instanceData, fullRoot, required);
    }
  }
}

function mergeThenSchemaInto(
  merged: Record<string, unknown>,
  thenBranch: Record<string, unknown>,
  instanceData: unknown,
  fullRoot?: unknown,
  required: Set<string> = new Set(),
): void {
  let th = thenBranch;
  if (fullRoot && th && typeof th === 'object') {
    th = dereferenceSchemaNodeInRoot(
      { ...th, $defs: (fullRoot as { $defs?: unknown }).$defs ?? {} },
      fullRoot,
    ) as Record<string, unknown>;
  }
  // FHS `StorageTank` is `{ $ref: Tank, properties: { HeatSource } }`; shallow sibling merge in deref can drop
  // `Tank.properties` (volume, daily_losses, …). Restore Tank fields when the instance is a storage tank.
  if (
    fullRoot &&
    instanceData &&
    typeof instanceData === 'object' &&
    !Array.isArray(instanceData) &&
    (instanceData as { type?: string }).type === 'StorageTank'
  ) {
    const defs = (fullRoot as { $defs?: Record<string, unknown> }).$defs;
    const tank = defs?.Tank as { properties?: Record<string, unknown> } | undefined;
    const thProps = th.properties as Record<string, unknown> | undefined;
    if (tank?.properties && thProps && typeof thProps === 'object') {
      const tankProperties = cloneForFlatten(tank.properties);
      const baseHeaters = readRecord(tankProperties.HeatSource);
      const overrideHeaters = readRecord(thProps.HeatSource);
      th = {
        ...th,
        properties: {
          ...tankProperties,
          ...thProps,
          HeatSource: {
            ...baseHeaters, ...overrideHeaters,
            additionalProperties: { ...readRecord(baseHeaters.additionalProperties), ...readRecord(overrideHeaters.additionalProperties) },
          },
        },
      };
    }
  }
  if (Array.isArray(th.required)) th.required.forEach((key) => { if (typeof key === 'string') required.add(key); });
  if (th.properties && typeof th.properties === 'object' && !Array.isArray(th.properties)) {
    const props = th.properties as Record<string, unknown>;
    for (const [k, subSchema] of Object.entries(props)) {
      merged[k] = cloneForFlatten(subSchema);
    }
    if (Array.isArray(th.allOf)) {
      mergeAllOfListIntoMerged(merged, th.allOf as unknown[], instanceData, fullRoot, required);
    }
    return;
  }
  const nested = flattenIfThenAllOfProperties(cloneForFlatten(th), instanceData, fullRoot) as Record<string, unknown>;
  if (nested.properties && typeof nested.properties === 'object' && !Array.isArray(nested.properties)) {
    Object.assign(merged, nested.properties as Record<string, unknown>);
  }
}

/**
 * Merge conditional branches that match `instanceData` into `properties`, drop satisfied `allOf` / top-level `if`.
 * When `instanceData` is undefined, only unconditional `allOf` entries (no `if`) contribute.
 */
export function flattenIfThenAllOfProperties(
  node: unknown,
  instanceData?: unknown,
  fullRoot?: unknown,
): unknown {
  if (node == null || typeof node !== 'object' || Array.isArray(node)) return node;
  // A plant that is a `$ref` with its own fields (a7's pre-heated tank: a `StorageTank` with its own
  // cold water source) takes the target's fields too.
  const n = (fullRoot && typeof (node as { $ref?: unknown }).$ref === 'string'
    ? dereferenceSchemaNodeInRoot(node, fullRoot) : node) as Record<string, unknown>;
  const out: Record<string, unknown> = { ...n };

  const hadPropertiesKey = Object.prototype.hasOwnProperty.call(n, 'properties');
  const hadAllOf = Array.isArray(n.allOf);
  const hadTopConditional = !!(n.if && (n.then || n.else));
  if (!hadPropertiesKey && !hadAllOf && !hadTopConditional) {
    return out;
  }

  const baseProps =
    out.properties && typeof out.properties === 'object' && !Array.isArray(out.properties)
      ? ({ ...(out.properties as Record<string, unknown>) } as Record<string, unknown>)
      : ({} as Record<string, unknown>);

  const merged: Record<string, unknown> = {};
  const required = new Set(Array.isArray(n.required) ? n.required.filter((key): key is string => typeof key === 'string') : []);

  const topIf = out.if as Record<string, unknown> | undefined;
  const topThen = out.then as Record<string, unknown> | undefined;
  const topElse = out.else as Record<string, unknown> | undefined;
  if (topIf && (topThen || topElse)) {
    const useThen =
      instanceData !== undefined && jsonSchemaIfMatches(topIf, instanceData, fullRoot) ? true : false;
    const branch = useThen ? topThen : topElse;
    if (branch) mergeThenSchemaInto(merged, branch as Record<string, unknown>, instanceData, fullRoot, required);
    delete out.if;
    delete out.then;
    delete out.else;
  }

  const allOf = Array.isArray(out.allOf) ? (out.allOf as unknown[]) : null;
  if (allOf) {
    mergeAllOfListIntoMerged(merged, allOf, instanceData, fullRoot, required);
    delete out.allOf;
  }

  // Conditional `allOf` / `then` keys must win over any overlapping base `properties` from expansion.
  out.properties = { ...baseProps };
  for (const [key, branchSchema] of Object.entries(merged)) {
    // A branch that only says "not null" keeps the field's own type, unit and bounds, minus the null option.
    const base = baseProps[key];
    (out.properties as Record<string, unknown>)[key] = isNotNullOnly(branchSchema) && isRecord(base) ? unwrapNullableSchema(base) : branchSchema;
  }
  // A branch forbids a key with `false` or `{not: {}}`, or allows it only null (HEMIE's flow rates):
  // it is absent for this instance, not a control. Finalization omits it the same way (finalization.rs).
  const properties = out.properties as Record<string, unknown>;
  const forbidden = Object.keys(properties).filter((key) => isForbiddenSchemaNode(properties[key]) || (key in merged && isBareNullSchema(merged[key])));
  for (const key of forbidden) {
    delete properties[key];
    required.delete(key);
  }
  if (forbidden.length) out[FORBIDDEN_KEYS] = forbidden;
  if (required.size || Array.isArray(n.required)) out.required = [...required];
  delete out.unevaluatedProperties;

  if (out.properties && typeof out.properties === 'object' && !Array.isArray(out.properties)) {
    const pr = out.properties as Record<string, unknown>;
    const next: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(pr)) {
      const childInstance =
        instanceData && typeof instanceData === 'object' && !Array.isArray(instanceData)
          ? (instanceData as Record<string, unknown>)[k]
          : undefined;
      // A cylinder's thermostats are typed on its heaters (below), so its tank controls are not a field:
      // open moves a saved list onto the heaters (tankControlsOnHeaters).
      if (k === 'tank_controls' && isRecord(pr.HeatSource)) continue;
      if (k === 'test_data' && isRecord(v)) {
        const profile = readRecord(v.patternProperties)['M|L'];
        const profiles = isRecord(profile) ? { M: profile, L: profile } : readRecord(v.properties);
        next[k] = flattenIfThenAllOfProperties({ ...v, required: ['M'], properties: Object.fromEntries(Object.entries(profiles).map(([name, schema]) => [name, unwrapNullableSchema(readRecord(schema))])) }, childInstance, fullRoot);
      } else if (k === 'HeatSource' && isRecord(v) && isRecord(v.additionalProperties) && isRecord(childInstance)) {
        // A target whose heaters' thermostats sit in the cylinder's tank controls: each heater but
        // a solar one (it has its own control) shows the position, and the converter moves it
        // into the heater's tank control, so the user never types the heater's key.
        const tankControl = isRecord(pr.tank_controls) ? readRecord(dereferenceSchemaNodeInRoot(pr.tank_controls.items, fullRoot)) : {};
        const thermostat = readRecord(tankControl.properties).thermostat_position;
        next[k] = {
          ...v,
          'x-vulcan-heater-map': true,
          properties: Object.fromEntries(Object.entries(childInstance).map(([name, heater]) => {
            const flat = readRecord(flattenIfThenAllOfProperties(selectPlantVariant(v.additionalProperties, heater), heater, fullRoot));
            const own = readRecord(flat.properties);
            const withThermostat = isRecord(thermostat) && readRecord(heater).type !== 'SolarThermalSystem' && !own.thermostat_position
              ? { ...flat, properties: { ...own, thermostat_position: thermostat } }
              : flat;
            return [name, { ...withThermostat, 'x-vulcan-cylinder-heater': true }];
          })),
        };
      } else {
        // An optional object (`anyOf [object, null]`) gets its fields, not one JSON box.
        const unwrapped = isRecord(v) ? unwrapNullableSchema(v) : v;
        next[k] = flattenIfThenAllOfProperties(isRecord(unwrapped) && isRecord(unwrapped.properties) ? unwrapped : v, childInstance, fullRoot);
      }
    }
    out.properties = next;
  }

  if (Array.isArray(out.anyOf)) {
    out.anyOf = out.anyOf.map((x) => flattenIfThenAllOfProperties(x, instanceData, fullRoot));
  }
  if (Array.isArray(out.oneOf)) {
    out.oneOf = out.oneOf.map((x) => flattenIfThenAllOfProperties(x, instanceData, fullRoot));
  }

  return out;
}

/**
 * Whether a plant is a heat interface unit, which on HEM:FHS takes its heat from the network whatever a
 * preset it started from stored, so the form offers no choice on it. The one editor owner of the
 * converter's rule (`ensure_fhs_heat_source_wet_defaults`, builder.rs). It does not check the target:
 * each caller applies it only on HEM:FHS (`withStatedIsHeatNetwork`'s `fhs`; the System form and
 * `withHeatNetworkFactorFields` behind `fhsHeatNetworks` in AdvancedFieldsEditor.tsx).
 */
export const hiuTakesHeatNetwork = (plant: unknown): boolean => isRecord(plant) && plant.type === 'HIU';

/**
 * A `HeatSourceWet` plant with `is_heat_network` stated as the converter states it: false unless
 * stated, and always true for a heat interface unit on HEM:FHS (`fhs`). The FHS `HeatSourceWet`
 * top-level `if` keys off it, and presets often omit it.
 */
export function withStatedIsHeatNetwork(plant: unknown, fhs: boolean): unknown {
  if (!isRecord(plant)) return plant;
  if (fhs && hiuTakesHeatNetwork(plant)) return plant.is_heat_network === true ? plant : { ...plant, is_heat_network: true };
  if (plant.is_heat_network !== undefined) return plant;
  return { ...plant, is_heat_network: false };
}

function plantInstanceForFlatten(subtype: string, plant: unknown, hiuIsHeatNetwork: boolean): unknown {
  return subtype === 'HeatSourceWet' ? withStatedIsHeatNetwork(plant, hiuIsHeatNetwork) : plant;
}

function plantVariantForFlatten(node: unknown, plant: unknown, instance: unknown, root?: unknown, existingBuilding = false): unknown {
  return readRecord(plant).type ? selectPlantVariant(node, instance, root, existingBuilding) : node;
}

/** The typed variants under a plant schema, however deep the unions nest (EPC: pathway union, then type union). */
function typedPlantVariants(node: unknown, root: unknown): Record<string, unknown>[] {
  const found: Record<string, unknown>[] = [];
  const walk = (candidate: unknown) => {
    const resolved = isRecord(candidate) && typeof candidate.$ref === 'string' && root ? readRecord(dereferenceSchemaNodeInRoot(candidate, root)) : candidate;
    if (!isRecord(resolved)) return;
    if (isRecord(readRecord(resolved.properties).type)) { found.push(resolved); return; }
    for (const alternative of [...(Array.isArray(resolved.oneOf) ? resolved.oneOf : []), ...(Array.isArray(resolved.anyOf) ? resolved.anyOf : [])]) walk(alternative);
  };
  const n = readRecord(node);
  for (const alternative of [...(Array.isArray(n.oneOf) ? n.oneOf : []), ...(Array.isArray(n.anyOf) ? n.anyOf : [])]) walk(alternative);
  return found;
}

/**
 * The plant types a System section takes, from the target schema's own variants (the converter marker
 * `meta` is not a system). The existing-building forms are a subset of these, so one list serves both.
 */
export function systemPlantTypes(root: unknown, section: string): string[] {
  const map = readRecord(readRecord(readRecord(root).properties)[section]);
  const entries = isRecord(map.additionalProperties) ? map.additionalProperties : (Array.isArray(map.anyOf) ? map.anyOf.map((a) => readRecord(a).additionalProperties).find(isRecord) : undefined);
  const types = typedPlantVariants(entries, root).map((variant) => readRecord(readRecord(variant.properties).type).const);
  return [...new Set(types.filter((type): type is string => typeof type === 'string' && type !== 'meta'))];
}

/**
 * The row's extra_json after its single plant takes `type` (the plant's other inputs do not carry over).
 * A row holding several plants has no one plant to retype: null, so none is ever replaced.
 */
export function withSystemPlantType(extraJson: unknown, section: string, rowName: string, type: string): Record<string, unknown> | null {
  const extra = readRecord(extraJson);
  const plants = Object.keys(readRecord(extra[section]));
  if (plants.length > 1) return null;
  return { ...extra, [section]: { [plants[0] ?? rowName]: { type } } };
}

/** An existing-building (HEMIE) form is the one that carries `model_type`. */
function isHemiePlantVariant(variant: Record<string, unknown>): boolean {
  return 'model_type' in readRecord(variant.properties);
}

/**
 * Core schemas use discriminated unions where FHS uses if/then branches. The variant is the one whose
 * `type` (and any other `const` the plant states, such as a heat battery's `battery_type`) matches the
 * plant. Both pathways can carry a type; an existing building takes its own form, a new build the full one.
 * `model_type` is the converter's marker, never a field the user fills.
 */
function selectPlantVariant(node: unknown, instanceData: unknown, root?: unknown, existingBuilding = false): unknown {
  if (!isRecord(node) || !isRecord(instanceData)) return node;
  const sameType = typedPlantVariants(node, root).filter((variant) => readRecord(readRecord(variant.properties).type).const === instanceData.type);
  const agreeing = sameType.filter((variant) => Object.entries(readRecord(variant.properties)).every(([key, schema]) => (
    key === 'type' || key === 'model_type' || !isRecord(schema) || !('const' in schema) || instanceData[key] === undefined || instanceData[key] === schema.const
  )));
  const pool = agreeing.length ? agreeing : sameType;
  const match = pool.find((variant) => isHemiePlantVariant(variant) === existingBuilding) ?? pool[0];
  if (!match) return node;
  const properties = { ...readRecord(match.properties) };
  delete properties.model_type;
  // Variants of one type that differ by a `const` the plant has not stated (a heat battery's `battery_type`):
  // offer the choice, which then selects the variant.
  const sameForm = pool.filter((variant) => isHemiePlantVariant(variant) === isHemiePlantVariant(match));
  for (const [key, schema] of Object.entries(properties)) {
    if (key === 'type' || instanceData[key] !== undefined || !isRecord(schema) || !('const' in schema)) continue;
    const choices = sameForm.flatMap((variant) => {
      const value = readRecord(readRecord(variant.properties)[key]).const;
      return typeof value === 'string' ? [value] : [];
    });
    if (choices.length > 1) properties[key] = { type: 'string', enum: [...new Set(choices)], title: schema.title };
  }
  return {
    ...node, ...match, oneOf: undefined, anyOf: undefined, properties,
    ...(Array.isArray(match.required) ? { required: match.required.filter((key) => key !== 'model_type') } : {}),
  };
}

/**
 * The optional object parts `flattenSystemSubtypePlantSchemas` leaves out because the plant JSON lacks
 * them (for example a heat pump's `BufferTank`), so the editor can offer to add each one.
 */
export function listAbsentOptionalPlantParts(
  subschema: Record<string, unknown>,
  subtype: string,
  plantDataMap?: Record<string, unknown> | null,
  fullRoot?: unknown,
  existingBuilding = false,
  hiuIsHeatNetwork = false,
): { plant: string; part: string; title: string }[] {
  const inner = (subschema.properties as Record<string, unknown> | undefined)?.[subtype] as Record<string, unknown> | undefined;
  const plantProps = inner?.properties as Record<string, unknown> | undefined;
  if (!plantProps || !plantDataMap) return [];
  const out: { plant: string; part: string; title: string }[] = [];
  for (const [plant, v] of Object.entries(plantProps)) {
    const raw = plantDataMap[plant];
    const plantInstance = plantInstanceForFlatten(subtype, raw, hiuIsHeatNetwork);
    if (!isRecord(plantInstance)) continue;
    const selected = plantVariantForFlatten(v, raw, plantInstance, fullRoot, existingBuilding);
    const flat = flattenIfThenAllOfProperties(cloneForFlatten(selected), plantInstance, fullRoot) as Record<string, unknown>;
    const kept = readRecord((omitAbsentOptionalObjectPropertiesFromSchema(flat, plantInstance) as Record<string, unknown>).properties);
    for (const [part, sch] of Object.entries(readRecord(flat.properties))) {
      if (part in kept || part in plantInstance) continue;
      const title = readRecord(sch).title;
      out.push({ plant, part, title: typeof title === 'string' ? title : part.replace(/_/g, ' ') });
    }
  }
  return out;
}

/** Deep-flatten each plant schema under `properties[subtype].properties` using live plant JSON. */
export function flattenSystemSubtypePlantSchemas(
  subschema: Record<string, unknown>,
  subtype: string,
  plantDataMap?: Record<string, unknown> | null,
  fullRoot?: unknown,
  existingBuilding = false,
  hiuIsHeatNetwork = false,
): Record<string, unknown> {
  const rootProps = subschema.properties as Record<string, unknown> | undefined;
  const inner = rootProps?.[subtype] as Record<string, unknown> | undefined;
  const plantProps = inner?.properties as Record<string, unknown> | undefined;
  if (!inner || !plantProps) return subschema;

  const nextPlants: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(plantProps)) {
    const raw =
      plantDataMap && typeof plantDataMap === 'object' && !Array.isArray(plantDataMap)
        ? plantDataMap[k]
        : undefined;
    const plantInstance = plantInstanceForFlatten(subtype, raw, hiuIsHeatNetwork);
    const selected = plantVariantForFlatten(v, raw, plantInstance, fullRoot, existingBuilding);
    let flat = flattenIfThenAllOfProperties(cloneForFlatten(selected), plantInstance, fullRoot) as Record<string, unknown>;
    if (plantInstance && typeof plantInstance === 'object' && !Array.isArray(plantInstance)) {
      flat = omitAbsentOptionalObjectPropertiesFromSchema(flat, plantInstance) as Record<string, unknown>;
    }
    if (readRecord(raw).type === 'HeatPump' && isRecord(flat.properties)) {
      // Engines derive exhaust airflow from ventilation; this optional Core reference is unused.
      delete flat.properties.MechanicalVentilation;
    }
    nextPlants[k] = flat;
  }
  return {
    ...subschema,
    properties: {
      ...(subschema.properties as Record<string, unknown>),
      [subtype]: {
        ...inner,
        properties: nextPlants,
      },
    },
  };
}

/** The target's derived values for one row's own fields (`/Wet Emitters/Radiator`, `/OnSiteGeneration/South`), by field; undefined when none. */
export function rowDerivedDefaults(derived: TargetSystemDefaults['derived'] | undefined, rowPath: string): Record<string, unknown> | undefined {
  const applied = (derived ?? []).filter((item) => item.path === rowPath);
  return applied.length ? Object.fromEntries(applied.map((item) => [item.field, item.value])) : undefined;
}

/**
 * The target's derived values by each field's own model path (`/SpaceHeatSystem/Heating circuit/design_flow_temp`),
 * so a value derived for one of several like objects (two coils of one cylinder) shows on that one only.
 */
export function derivedFieldDefaults(derived: TargetSystemDefaults['derived'] | undefined): Record<string, unknown> {
  return Object.fromEntries((derived ?? []).map((item) => [`${item.path}/${item.field.replace(/~/g, '~0').replace(/\//g, '~1')}`, item.value]));
}

/**
 * Field defaults for an element's systems on an existing building: the DESNZ-defined
 * defaults the conversion states for a direct feed's maximum power (15 kW), a mixer shower's
 * flow rate without a product (9 L/min), a direct electric boiler's manufacture year (unknown) and
 * a cylinder heater's position (0.2 of the tank height).
 */
export function systemFieldDefaults(
  extraJson: unknown,
  existing: boolean,
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  const extra = readRecord(extraJson);
  // HEM recirculates no return water unless a fraction is stated (`unwrap_or(0.0)` in the engine's emitters).
  if (Object.values(readRecord(extra.SpaceHeatSystem)).some((system) => readRecord(system).type === 'WetDistribution')) out.bypass_fraction_recirculated ??= 0;
  if (existing) {
    const sources = Object.values(readRecord(extra.HeatSourceWet)).map(readRecord);
    if (sources.some((source) => source.type === 'DirectFeed')) out.power_max ??= 15;
    // A direct electric boiler with neither its manufacture year nor its pump power: year unknown.
    if (sources.some((source) => source.type === 'DirectElectricBoiler' && source.electricity_circ_pump === undefined)) out.manufacture_year ??= 'unknown';
    // `tank_descriptors` (hemie_systems.rs): a tank with no size takes the volume category
    // "Inaccessible", and with no standing loss, efficiency class or pump power the install year "unknown".
    for (const plant of Object.values(readRecord(extra.HotWaterSource))) {
      const tank = readRecord(plant);
      if (tank.type !== 'StorageTank') continue;
      const has = (key: string) => tank[key] !== undefined && tank[key] !== null && tank[key] !== '';
      if (!['volume', 'external_diameter', 'external_height', 'tank_volume_category'].some(has)) out.tank_volume_category ??= 'Inaccessible';
      if (!['daily_losses', 'energy_efficiency_class', 'installation_year', 'pump_power_at_flow_rate'].some(has)) out.installation_year ??= 'unknown';
      // A cylinder's heater sits at 0.2 of the tank height unless stated (DESNZ-defined; HEMIE applies it).
      if (Object.values(readRecord(tank.HeatSource)).length) out.heater_position ??= 0.2;
    }
    const showers = Object.values(readRecord(readRecord(extra.HotWaterDemand).Shower)).map(readRecord);
    if (showers.some((shower) => shower.type === 'MixerShower' && shower.product_id === undefined)) out.flowrate ??= 9;
  }
  return out;
}

// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { roundToTwoDecimals } from '../geometry/constants';
import {
  arealHeatCapacityBandFromJPerM2K,
  arealHeatCapacityJPerM2KFromBand,
  arealHeatCapacityWrite,
  resolveFabricArealHeatCapacityForElement,
} from './assemblyCalculator';
import type { ArealHeatCapacityInput } from '../../../geometry-editor-host/src/schemaPort';
import type { FhsMassDistributionClass } from './assemblyMassHeuristic';
import { toFhsMassDistributionClass } from './assemblyMassHeuristic';
import { shouldUseHeatedAdjacentHalfConstructionFabric } from './assemblyMaterialFabric';
import type { AssemblyElementMode, VulcanAssemblyV1Envelope } from './assemblyTypes';

/** Short labels aligned with HEM-TP-07 / BS EN ISO 52016-1 mass distribution classes. */
export const MASS_CLASS_MEANINGS: Record<'D' | 'I' | 'E' | 'IE' | 'M', string> = {
  I: 'Mass mainly on the room side (e.g. external insulation).',
  E: 'Mass mainly on the external side (e.g. internal insulation).',
  IE: 'Mass on both sides of the insulation (e.g. filled cavity).',
  D: 'Evenly distributed or negligible mass (e.g. uninsulated solid, lightweight).',
  M: 'Mass near the middle (insulation both sides of the structural leaf).',
};

/** Short option labels for the `MassDistributionClass` values, which do not fit a dropdown. */
export const MASS_CLASS_LABELS: Record<FhsMassDistributionClass, string> = {
  'I: Mass concentrated at internal side': 'I: Internal side',
  'E: Mass concentrated at external side': 'E: External side',
  'IE: Mass divided over internal and external side': 'IE: Both sides',
  'D: Mass equally distributed': 'D: Evenly spread',
  'M: Mass concentrated inside': 'M: Middle',
};

/** TP-07-style commentary keyed by the exact FHS `MassDistributionClass` string. */
export const FHS_MASS_CLASS_COMMENTARY: Record<FhsMassDistributionClass, string> = {
  'I: Mass concentrated at internal side': MASS_CLASS_MEANINGS.I,
  'E: Mass concentrated at external side': MASS_CLASS_MEANINGS.E,
  'IE: Mass divided over internal and external side': MASS_CLASS_MEANINGS.IE,
  'D: Mass equally distributed': MASS_CLASS_MEANINGS.D,
  'M: Mass concentrated inside': MASS_CLASS_MEANINGS.M,
};

export function parseVulcanAssemblyV1FromExtraJson(extra: unknown): VulcanAssemblyV1Envelope | null {
  if (!extra || typeof extra !== 'object' || Array.isArray(extra)) return null;
  const raw = (extra as Record<string, unknown>).vulcan_assembly_v1;
  if (!raw || typeof raw !== 'object' || raw === null) return null;
  const v = raw as Record<string, unknown>;
  if (v.schemaVersion !== 1) return null;
  if (typeof v.assemblyId !== 'string' || typeof v.appliedAt !== 'string') return null;

  const legacyMass = v.massDistributionClass ?? v.massDistributionSuggestion;
  let massDistributionClass: FhsMassDistributionClass | undefined;
  if (typeof legacyMass === 'string' && legacyMass.trim()) {
    const coerced = toFhsMassDistributionClass(legacyMass.trim());
    if (coerced) massDistributionClass = coerced;
  }

  const normalized = { ...v } as Record<string, unknown>;
  delete normalized.massDistributionSuggestion;
  if (massDistributionClass) {
    normalized.massDistributionClass = massDistributionClass;
  } else {
    delete normalized.massDistributionClass;
  }

  return normalized as unknown as VulcanAssemblyV1Envelope;
}

/**
 * The fabric fields an applied assembly owns, each with the value the assembly wrote. A heat
 * capacity or mass class the layers do not give (a material without density) is the element's own:
 * an edit to it keeps the layers, and a layer edit keeps it (`givenOnlyFields`). A wall's, roof's or
 * partition's U-value and resistance are derived from the layers, never stored, so any typed value
 * is an override. Ground U is left out: it is computed from the floor model, not written by the assembly.
 */
const givenOnlyFields = new Set(['areal_heat_capacity', 'mass_distribution_class']);
const ASSEMBLY_FABRIC_FIELDS: Record<string, (e: Record<string, unknown>) => unknown> = {
  u_value: () => undefined,
  u_value_whole_wall: () => undefined,
  thermal_resistance_construction: () => undefined,
  thermal_resistance_floor_construction: (e) => e.thermalResistanceConstruction_m2K_W,
  thermal_resist_insul: (e) => e.thermalResistanceGroundInsulation_m2K_W,
  areal_heat_capacity: (e) => e.arealHeatCapacityWrittenToElement_J_m2K,
  mass_distribution_class: (e) => e.massDistributionClass,
  // The partition and party-wall mappings read R as half or full construction by this basis.
  // An envelope without a snapshot mode has no known basis, so any basis edit counts as an override.
  construction_basis: (e) => {
    const mode = (e.assemblySnapshot as { elementMode?: AssemblyElementMode } | undefined)?.elementMode;
    if (mode === undefined) return undefined;
    return shouldUseHeatedAdjacentHalfConstructionFabric(mode) ? 'half' : 'full';
  },
};

function comparableFabricValue(field: string, value: unknown): unknown {
  if (value === undefined || value === null || value === '') return undefined;
  if (field === 'mass_distribution_class') return toFhsMassDistributionClass(String(value)) ?? value;
  const n = typeof value === 'number' ? value : Number(String(value).trim());
  return Number.isFinite(n) ? n : value;
}

function sameFabricValue(field: string, a: unknown, b: unknown): boolean {
  // The envelope keeps the J/(m²·K) of the class it wrote, on its target's scale; the scales share no value.
  if (field === 'areal_heat_capacity' && typeof a !== typeof b && (typeof a === 'string' || typeof b === 'string')) {
    const [label, j] = typeof a === 'string' ? [a, b] : [b as string, a];
    return typeof j === 'number' && (['surface', 'full_depth'] as const)
      .some((scale) => Math.abs((arealHeatCapacityJPerM2KFromBand(label, scale) ?? Number.NaN) - j) <= 1e-6);
  }
  const x = comparableFabricValue(field, a);
  const y = comparableFabricValue(field, b);
  return typeof x === 'number' && typeof y === 'number' ? Math.abs(x - y) <= 1e-6 : x === y;
}

/**
 * The fields a build-up wrote that still hold its values (its heat capacity and mass
 * distribution), from the live envelope or one set aside under a typed U-value. When the layers go,
 * these go too: left behind, a value the layers derived would read as typed.
 */
export function layerWrittenFields(extra: Readonly<Record<string, unknown>>): string[] {
  const envelope = (extra.vulcan_assembly_v1 ?? extra[ASSEMBLY_SET_ASIDE_KEY]) as Record<string, unknown> | undefined;
  if (!envelope || typeof envelope !== 'object') return [];
  const written: [string, unknown][] = [
    ['areal_heat_capacity', envelope.arealHeatCapacityWrittenToElement_J_m2K],
    ['mass_distribution_class', envelope.massDistributionClass],
  ];
  return written.filter(([field, value]) => value !== undefined && extra[field] !== undefined && sameFabricValue(field, extra[field], value))
    .map(([field]) => field);
}

/**
 * Where an override keeps the layers it replaced: a UI-only key (the `_` prefix keeps it out of
 * the HEM input), so the converter sees an element with no build-up, as it did when an override
 * removed it. A field put back at the layers' value (a U-value or resistance also blank) brings them back.
 */
export const ASSEMBLY_SET_ASIDE_KEY = '_vulcan_assembly_v1_overridden';

/**
 * Where a typed U-value keeps an existing wall's edited age band rows (`wall_layers`) while it
 * overrides them on Layers: UI-only, as `ASSEMBLY_SET_ASIDE_KEY`. A blank U-value and resistance
 * bring them back. They live only while the element has no build-up: one applied or set aside
 * replaces them (`dropAssemblyEnvelopeOnFabricOverride`).
 */
export const WALL_LAYERS_SET_ASIDE_KEY = '_wall_layers_overridden';

/** The typed U-value inputs: a U-value, a resistance, a party wall's whole-wall U. */
const TYPED_FABRIC_KEYS = ['u_value', 'thermal_resistance_construction', 'u_value_whole_wall'] as const;

/**
 * An element with a typed U-value input and no layers applied (none, or set aside): it is on the
 * U-value method, so layers it is given (applied to several elements at once) go to
 * `ASSEMBLY_SET_ASIDE_KEY`, and Layers brings them back (`thermalMethodSwitchPatch`). A ground
 * floor's U-value is its calculation's, not an override.
 */
export function typedFabricOverride(element: { type?: string; extra_json?: unknown }): boolean {
  if (element.type === 'BuildingElementGround' || parseVulcanAssemblyV1FromExtraJson(element.extra_json)) return false;
  const extra = (element.extra_json ?? {}) as Record<string, unknown>;
  return TYPED_FABRIC_KEYS.some((key) => comparableFabricValue(key, extra[key] ?? (element as Record<string, unknown>)[key]) !== undefined);
}

/** The layers an override set aside, when the element has no applied ones. */
export function setAsideAssemblyEnvelope(extra: unknown): VulcanAssemblyV1Envelope | null {
  if (!extra || typeof extra !== 'object' || Array.isArray(extra)) return null;
  const record = extra as Record<string, unknown>;
  return record.vulcan_assembly_v1 ? null : parseVulcanAssemblyV1FromExtraJson({ vulcan_assembly_v1: record[ASSEMBLY_SET_ASIDE_KEY] });
}

/**
 * The values layers write to the element's fields, by field: a floor's resistances, heat capacity
 * (a class label where the target takes one) and mass class.
 */
export function envelopeFabricValues(
  envelope: VulcanAssemblyV1Envelope,
  elementType: string | undefined,
  subtype: string | undefined,
  arealHeatCapacity: ArealHeatCapacityInput,
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  // A wall's, roof's or partition's U-value and resistance are derived (lib/assemblyFabric.ts), not stored.
  if (elementType === 'BuildingElementGround' && typeof envelope.thermalResistanceConstruction_m2K_W === 'number') {
    out.thermal_resistance_floor_construction = envelope.thermalResistanceConstruction_m2K_W;
  }
  if (typeof envelope.thermalResistanceGroundInsulation_m2K_W === 'number') {
    out.thermal_resist_insul = envelope.thermalResistanceGroundInsulation_m2K_W;
  }
  if (typeof envelope.arealHeatCapacityWrittenToElement_J_m2K === 'number' && elementType) {
    const jWritten = envelope.arealHeatCapacityWrittenToElement_J_m2K;
    // A target that takes a class stores its label; the envelope keeps the class's J/(m²·K).
    const write = arealHeatCapacityWrite(arealHeatCapacity, elementType);
    out.areal_heat_capacity = write === 'number' ? jWritten : arealHeatCapacityBandFromJPerM2K(jWritten, write);
  }
  if (typeof envelope.massDistributionClass === 'string') {
    out.mass_distribution_class = envelope.massDistributionClass;
  }
  if (
    elementType === 'BuildingElementGround' &&
    subtype === 'Suspended_floor' &&
    typeof envelope.suspendedHeightUpperSurfaceM === 'number' &&
    Number.isFinite(envelope.suspendedHeightUpperSurfaceM)
  ) {
    out.height_upper_surface = roundToTwoDecimals(envelope.suspendedHeightUpperSurfaceM);
  }
  return out;
}

/** The fields whose blank brings set-aside layers back (the layers derive them). */
const BLANK_RESTORES = new Set(['u_value', 'thermal_resistance_construction']);

/**
 * An edit to an element whose layers are set aside. A row edit (new set-aside layers) moves
 * every value that still held the old layers' value. Otherwise, a U-value or resistance cleared
 * brings the layers back, with every value they give, whatever the other fields say (the typed U and
 * resistance go: the layers derive them). A heat capacity or mass class put back does so only when
 * the U-value and resistance are already blank.
 */
function editWithLayersSetAside(
  elementType: string,
  prev: Record<string, unknown>,
  nextExtra: Record<string, unknown>,
  arealHeatCapacity: ArealHeatCapacityInput,
): Record<string, unknown> {
  // An existing wall's rows set aside under a typed U come back once the U and resistance are blank.
  if (nextExtra[WALL_LAYERS_SET_ASIDE_KEY] !== undefined && !nextExtra.vulcan_assembly_v1
    && [...BLANK_RESTORES].every((field) => comparableFabricValue(field, nextExtra[field]) === undefined)) {
    const back: Record<string, unknown> = { ...nextExtra, wall_layers: nextExtra[WALL_LAYERS_SET_ASIDE_KEY] };
    delete back[WALL_LAYERS_SET_ASIDE_KEY];
    return back;
  }
  const envelope = setAsideAssemblyEnvelope(nextExtra);
  if (!envelope || elementType === 'BuildingElementGround') return nextExtra;
  const sources = envelopeFabricValues(envelope, elementType, undefined, arealHeatCapacity);
  const before = setAsideAssemblyEnvelope(prev);
  if (before && JSON.stringify(prev[ASSEMBLY_SET_ASIDE_KEY]) !== JSON.stringify(nextExtra[ASSEMBLY_SET_ASIDE_KEY])) {
    const old = envelopeFabricValues(before, elementType, undefined, arealHeatCapacity);
    const next = { ...nextExtra };
    for (const [field, value] of Object.entries(sources)) {
      if (field in old && sameFabricValue(field, old[field], nextExtra[field])) next[field] = value;
    }
    return next;
  }
  // The layers' U-value and resistance are derived, not stored: a blank one is at the layers.
  const atLayers = (field: string) => sameFabricValue(field, sources[field], nextExtra[field])
    || (BLANK_RESTORES.has(field) && comparableFabricValue(field, nextExtra[field]) === undefined);
  const edited = [...new Set([...Object.keys(sources), ...BLANK_RESTORES])]
    .filter((field) => !sameFabricValue(field, prev[field], nextExtra[field]));
  // A U or R reset decides alone. A heat capacity or mass class back at the layers' value restores
  // them only once the U-value and resistance follow the layers too: otherwise it sets that field.
  const reset = edited.length > 0 && edited.every(atLayers)
    && (edited.some((field) => BLANK_RESTORES.has(field)) || [...BLANK_RESTORES].every(atLayers));
  if (!reset) return nextExtra;
  const rest: Record<string, unknown> = { ...nextExtra, ...sources, vulcan_assembly_v1: nextExtra[ASSEMBLY_SET_ASIDE_KEY] };
  delete rest[ASSEMBLY_SET_ASIDE_KEY];
  for (const field of BLANK_RESTORES) delete rest[field];
  // The layers give a party wall's half U and R: a typed whole-wall or interpreted U would go with them stale.
  if (elementType === 'BuildingElementPartyWall') {
    delete rest.u_value_whole_wall;
    delete rest.u_value_interpreted_value;
  }
  return rest;
}

/**
 * An applied assembly makes its fabric values derived. Changing one of them to anything but the
 * assembly's own value is an override, and the override sets `vulcan_assembly_v1` aside
 * (`ASSEMBLY_SET_ASIDE_KEY`) so the element has one unambiguous fabric source. An atomic write of
 * the assembly's own value (a fresh apply that brings its own envelope) keeps it, and replaces any
 * layers set aside. Returns `nextExtra` itself when nothing changes.
 *
 * An overridden U that is a number also removes the assembly's `thermal_resistance_construction`
 * (unless the same edit sets it; clearing U leaves R as the source): the converter keeps R and drops U when both are present, and the party-wall and
 * half-construction mappings derive R from U only when R is absent. The other values stay, now as
 * entered values: an overridden R already wins over U, whole-wall U is an input independent of R,
 * and areal heat capacity and mass class are independent of both.
 */
export function dropAssemblyEnvelopeOnFabricOverride(
  elementType: string,
  prevExtra: unknown,
  nextExtra: Record<string, unknown>,
  arealHeatCapacity: ArealHeatCapacityInput,
): Record<string, unknown> {
  // A write that changes the value, or applies an assembly, ends the number set aside for a class.
  if (nextExtra[TYPED_AREAL_HEAT_CAPACITY_KEY] !== undefined && (nextExtra.vulcan_assembly_v1 || !sameFabricValue('areal_heat_capacity', prevExtra && typeof prevExtra === 'object' ? (prevExtra as Record<string, unknown>).areal_heat_capacity : undefined, nextExtra.areal_heat_capacity))) {
    nextExtra = { ...nextExtra };
    delete nextExtra[TYPED_AREAL_HEAT_CAPACITY_KEY];
  }
  // Rows set aside live only while there is no build-up: a build-up, applied or set aside, replaces them.
  if (nextExtra[WALL_LAYERS_SET_ASIDE_KEY] !== undefined && (nextExtra.vulcan_assembly_v1 || nextExtra[ASSEMBLY_SET_ASIDE_KEY] !== undefined)) {
    nextExtra = { ...nextExtra };
    delete nextExtra[WALL_LAYERS_SET_ASIDE_KEY];
  }
  const envelope = nextExtra.vulcan_assembly_v1;
  const prev = prevExtra && typeof prevExtra === 'object' ? (prevExtra as Record<string, unknown>) : {};
  if (!envelope || typeof envelope !== 'object') return editWithLayersSetAside(elementType, prev, nextExtra, arealHeatCapacity);
  if (nextExtra[ASSEMBLY_SET_ASIDE_KEY] !== undefined) {
    nextExtra = { ...nextExtra };
    delete nextExtra[ASSEMBLY_SET_ASIDE_KEY];
  }
  // A layer edit whose layers give no heat capacity (or mass class) keeps the element's own one:
  // the apply clears only a value the previous layers wrote.
  if (prev.vulcan_assembly_v1 && JSON.stringify(prev.vulcan_assembly_v1) !== JSON.stringify(envelope)) {
    const written = new Set(layerWrittenFields(prev));
    for (const field of givenOnlyFields) {
      if (nextExtra[field] === undefined && prev[field] !== undefined && !written.has(field)
        && ASSEMBLY_FABRIC_FIELDS[field]!(envelope as Record<string, unknown>) === undefined) {
        nextExtra = { ...nextExtra, [field]: prev[field] };
      }
    }
  }
  const changed = (field: string) => !sameFabricValue(field, prev[field], nextExtra[field]);
  const overridden = Object.entries(ASSEMBLY_FABRIC_FIELDS).flatMap(([field, assemblyValue]) =>
    !(field === 'u_value' && elementType === 'BuildingElementGround')
    && !(givenOnlyFields.has(field) && assemblyValue(envelope as Record<string, unknown>) === undefined)
    && changed(field)
    && !sameFabricValue(field, assemblyValue(envelope as Record<string, unknown>), nextExtra[field])
      ? [field]
      : []);
  if (overridden.length === 0) return nextExtra;
  const rest: Record<string, unknown> = { ...nextExtra, [ASSEMBLY_SET_ASIDE_KEY]: envelope };
  delete rest.vulcan_assembly_v1;
  if (
    overridden.includes('u_value')
    && typeof comparableFabricValue('u_value', rest.u_value) === 'number'
    && !changed('thermal_resistance_construction')
  ) {
    delete rest.thermal_resistance_construction;
  }
  return rest;
}

/**
 * The number a user typed for areal heat capacity, set aside when a target switch fits it to a
 * class (`value`, with the class that stands in for it, `as`). A switch to a target that takes a
 * number brings it back while the class is still `as`. A write that changes the value, a user
 * pick or an applied assembly, deletes it (dropAssemblyEnvelopeOnFabricOverride). UI-only: the converter ignores `_` keys.
 */
export const TYPED_AREAL_HEAT_CAPACITY_KEY = '_vulcan_typed_areal_heat_capacity';

/**
 * A loaded element's `extra_json` with its areal heat capacity fitted to its target, or undefined
 * when it already fits. A value an applied assembly wrote
 * (it still equals the envelope's) is derived: it is worked out again from the assembly's layer
 * sum, so a class written on another target's scale follows this target's. A user's own value has
 * no envelope (overriding removes it) and stays, except that a number where the target takes a
 * class becomes the nearest class on the target's scale, the number set aside to come back.
 */
export function alignedArealHeatCapacity(
  element: { type: string; extra_json?: unknown },
  input: ArealHeatCapacityInput,
  { setAside = false }: { setAside?: boolean } = {},
): Record<string, unknown> | undefined {
  const extra = element.extra_json;
  if (!extra || typeof extra !== 'object' || Array.isArray(extra)) return undefined;
  const record = extra as Record<string, unknown>;
  const write = arealHeatCapacityWrite(input, element.type);
  const value = record.areal_heat_capacity;
  const envelope = record.vulcan_assembly_v1 as Record<string, unknown> | undefined;
  const layerSum = envelope?.arealHeatCapacity_J_m2K;
  const written = envelope?.arealHeatCapacityWrittenToElement_J_m2K;
  if (typeof layerSum === 'number' && typeof written === 'number' && sameFabricValue('areal_heat_capacity', value, written)) {
    const derived = resolveFabricArealHeatCapacityForElement(layerSum, write);
    const derivedJ = write === 'number' ? derived : arealHeatCapacityJPerM2KFromBand(derived, write);
    const { [TYPED_AREAL_HEAT_CAPACITY_KEY]: stale, ...kept } = record;
    if (derived === value && derivedJ === written && stale === undefined) return undefined;
    return { ...kept, areal_heat_capacity: derived, vulcan_assembly_v1: { ...envelope, arealHeatCapacityWrittenToElement_J_m2K: derivedJ } };
  }
  const typed = record[TYPED_AREAL_HEAT_CAPACITY_KEY] as { value?: unknown; as?: unknown } | undefined;
  if (typeof value === 'number' && write !== 'number') {
    const band = arealHeatCapacityBandFromJPerM2K(value, write);
    if (band === undefined) return undefined;
    // Only a target switch sets the number aside: open and save fit it without a trace, as before.
    return { ...record, areal_heat_capacity: band, ...(setAside ? { [TYPED_AREAL_HEAT_CAPACITY_KEY]: { value, as: band } } : {}) };
  }
  if (typed !== undefined && write === 'number') {
    const rest = { ...record };
    delete rest[TYPED_AREAL_HEAT_CAPACITY_KEY];
    return typeof typed.value === 'number' && value === typed.as && !envelope ? { ...rest, areal_heat_capacity: typed.value } : rest;
  }
  return undefined;
}

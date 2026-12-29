// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { openNoticeLine, shownValue } from './openNoticeLine';
import type { Element } from '../geometry/types';
import { ASSEMBLY_SET_ASIDE_KEY, layerWrittenFields, parseVulcanAssemblyV1FromExtraJson } from './assemblyAppliedUi';
import { cavityHeatFlowDirectionForPitch, resolveAssemblyHeatTransferContext } from './assemblyCavityModel';
import { fhsMassDistributionFromSuggestion, suggestMassDistributionClass, type FhsMassDistributionClass } from './assemblyMassHeuristic';
import type { AssemblyLayer, MaterialRow } from './assemblyTypes';
import { ownMaterials } from './assemblyUserLibrary';
import { getElementShape } from './shapeUtils';
import { arealHeatCapacityJPerM2KFromBand, arealHeatCapacityWrite, resolveFabricArealHeatCapacityForElement } from './assemblyCalculator';
import { roundToTwoDecimals } from '../geometry/constants';
import type { ArealHeatCapacityInput } from '../../../geometry-editor-host/src/schemaPort';

/**
 * A build-up's U-value, construction resistance and areal heat capacity live once, in Rust
 * (`vulcan-model-transform` `assembly_fabric`, BS EN ISO 6946). A host whose WASM carries it
 * registers it here. The arguments are the element's `vulcan_assembly_v1` as JSON, its HEM type,
 * pitch, whether it is a roof (the inverted-roof correction) and a ground floor's `floor_type`; it
 * returns `{"fabric": {...}}` or `{"errors": [...]}` as JSON.
 */
export type AssemblyFabricCalculator = (
  envelopeJson: string,
  elementType: string,
  pitch: number,
  isRoof: boolean,
  floorType: string | undefined,
) => string;

interface AssemblyFabricDetail {
  r_lower: number;
  r_upper: number;
  r_mean: number;
  r_series: number;
  r_se: number;
  u_before_rounding: number;
  delta_u_annex_f: number;
  delta_u_annex_f_total: number;
  annex_r1_index: number | null;
  air_void_level: 0 | 1 | 2;
  /** Each calculated layer's own series resistance, inside to outside. */
  layer_resistances: number[];
}

export interface AssemblyFabric {
  /** Two significant figures; null for a ground floor (its U is the floor calculation's). */
  u_value: number | null;
  /** `thermal_resistance_construction` (a ground floor's `thermal_resistance_floor_construction`), 2 dp. */
  thermal_resistance_construction: number;
  /** J/(m²·K), unrounded (half for a half construction); null when a layer lacks ρ and c. */
  areal_heat_capacity: number | null;
  thermal_resist_insul: number | null;
  height_upper_surface: number | null;
  detail: AssemblyFabricDetail;
}

export type AssemblyFabricResult = { fabric: AssemblyFabric; errors?: undefined } | { fabric?: undefined; errors: string[] };

export interface AssemblyFabricContext {
  elementType: string;
  pitch: number;
  isRoof: boolean;
  floorType?: string | null;
}

let calculator: AssemblyFabricCalculator | null = null;
// Display code asks on every render: one answer per input.
const memo = new Map<string, AssemblyFabricResult>();
const MEMO_LIMIT = 500;

export function setAssemblyFabricCalculator(next: AssemblyFabricCalculator | null): void {
  calculator = next;
  memo.clear();
}

/** True when this host can work out a build-up's U-value. */
export function hasAssemblyFabricCalculator(): boolean {
  return calculator !== null;
}

/** What a build-up (`vulcan_assembly_v1`) gives an element; null with no calculator registered. */
export function assemblyFabric(envelope: unknown, context: AssemblyFabricContext): AssemblyFabricResult | null {
  if (!calculator) return null;
  const json = JSON.stringify(envelope);
  const floorType = context.floorType ?? undefined;
  const key = `${context.elementType}|${context.pitch}|${context.isRoof}|${floorType ?? ''}|${json}`;
  let result = memo.get(key);
  if (!result) {
    result = JSON.parse(calculator(json, context.elementType, context.pitch, context.isRoof, floorType)) as AssemblyFabricResult;
    // ponytail: drops the whole memo when full; an LRU if a model ever outgrows it.
    if (memo.size >= MEMO_LIMIT) memo.clear();
    memo.set(key, result);
  }
  return result;
}

type FabricElement = Pick<Element, 'type'> & { extra_json?: unknown; pitch?: unknown; floor_type?: unknown; coordinates?: unknown };

/** The pitch the build-up's surface films take: a ground floor 180°, else the element's (90° when blank). */
export function assemblyPitchDegForElement(el: Pick<Element, 'type'> & { pitch?: unknown }): number {
  if (el.type === 'BuildingElementGround') return 180;
  const p = el.pitch;
  return typeof p === 'number' && Number.isFinite(p) ? p : 90;
}

export function inferOpaqueSubtype(el: FabricElement): 'wall' | 'roof' {
  const shape = getElementShape(el as Element);
  const p = el.pitch;
  // Not the drawn shape (any 0–90° slope draws as a sloped polygon, a mansard's steep lower slope too):
  // the ISO 6946 rule the calculator uses for heat flow: below 60° flows upwards (a roof); 60–120° is a wall.
  if (typeof p === 'number' && p > 0 && cavityHeatFlowDirectionForPitch(p) === 'upwards') return 'roof';
  // Flat roof: getElementShape reports a pitch-0 polygon as a plain 'polygon'.
  if (el.type === 'BuildingElementOpaque' && p === 0 && shape === 'polygon') return 'roof';
  return 'wall';
}

/**
 * What a build-up gives an element: its applied one (`vulcan_assembly_v1`) unless `envelope` names
 * another (layers a typed value set aside). Null when it has none or no calculator is registered.
 */
export function elementAssemblyFabric(
  element: FabricElement,
  envelope: unknown = parseVulcanAssemblyV1FromExtraJson(element.extra_json),
): AssemblyFabricResult | null {
  if (!envelope) return null;
  const ground = element.type === 'BuildingElementGround';
  return assemblyFabric(envelope, {
    elementType: element.type,
    pitch: assemblyPitchDegForElement(element),
    isRoof: !ground && inferOpaqueSubtype(element) === 'roof',
    floorType: ground && typeof element.floor_type === 'string' ? element.floor_type : undefined,
  });
}

/** True for layers of which one, or its studs, has no material: the library does not have it, or none is chosen yet. */
export const lacksMaterial = (layers: readonly AssemblyLayer[]): boolean => layers.some((layer) =>
  layer.kind === 'solid' && (!layer.materialId || !!layer.repeatingBridges?.some((bridge) => !bridge.bridgeMaterialId)));

function finite(value: unknown): number | undefined {
  if (typeof value === 'number') return Number.isFinite(value) ? value : undefined;
  if (typeof value !== 'string' || value.trim() === '') return undefined;
  const n = Number(value);
  return Number.isFinite(n) ? n : undefined;
}

function storedValue(element: FabricElement, key: string): number | undefined {
  const extra = element.extra_json && typeof element.extra_json === 'object' ? (element.extra_json as Record<string, unknown>) : {};
  return finite(extra[key]);
}

/** The element's U-value: its layers' when they give one, else the stored value. */
export function elementFabricU(element: FabricElement): number | undefined {
  const derived = element.type === 'BuildingElementGround' ? undefined : elementAssemblyFabric(element)?.fabric?.u_value;
  return derived ?? storedValue(element, 'u_value');
}

/** The element's construction resistance (a ground floor's floor construction): its layers' when they give one, else stored. */
export function elementFabricR(element: FabricElement): number | undefined {
  if (element.type === 'BuildingElementGround') return storedValue(element, 'thermal_resistance_floor_construction');
  return elementAssemblyFabric(element)?.fabric?.thermal_resistance_construction ?? storedValue(element, 'thermal_resistance_construction');
}

/**
 * The element's whole construction resistance, for a section through it (the thermal-bridge
 * solver). A party wall or partition states half of it: its layers always, a stored R unless its
 * `construction_basis` is full.
 */
export function elementFullConstructionR(element: FabricElement): number | undefined {
  const r = elementFabricR(element);
  if (r === undefined || (element.type !== 'BuildingElementPartyWall' && element.type !== 'BuildingElementAdjacentConditionedSpace')) return r;
  const extra = element.extra_json && typeof element.extra_json === 'object' ? (element.extra_json as Record<string, unknown>) : {};
  const half = elementAssemblyFabric(element)?.fabric !== undefined || extra.construction_basis !== 'full';
  return half ? r * 2 : r;
}

/** The mass distribution class that layers give; a well ventilated cavity ends them. Undefined where a heat capacity is not known. */
export function layersMassClass(layers: AssemblyLayer[], pitchDeg: number, materialsById: Map<string, MaterialRow>): FhsMassDistributionClass | undefined {
  const code = suggestMassDistributionClass(resolveAssemblyHeatTransferContext(layers, pitchDeg).effectiveLayers, materialsById);
  return code && fhsMassDistributionFromSuggestion(code);
}

/** The values the layers give an element's HEM input, and the words a notice names them by. */
const GROUND_VALUES = [
  ['thermal_resistance_floor_construction', 'floor construction resistance', (f: AssemblyFabric) => f.thermal_resistance_construction],
  ['thermal_resist_insul', 'insulation resistance below the void', (f: AssemblyFabric) => f.thermal_resist_insul],
  ['height_upper_surface', 'void height', (f: AssemblyFabric) => f.height_upper_surface],
] as const;

/**
 * Brings an opened model's stored copies in line with its layers, as the converter derives them
 * (`assembly_u_value.rs` `derive_assembly_row`). A wall, roof or partition loses its stored U-value
 * and resistance (the editor shows the layers'); a ground floor takes its layers' R_f, R_g and void
 * height (its floor calculation reads them); every element takes its layers' areal heat capacity on
 * the target's scale (`arealHeatCapacity`), with the envelope's record of it, and the mass distribution class that
 * its layers give, unless the assessor chose another or the library lacks a material. Each stored value that
 * differed is listed ("Wall (S): U-value 0.8 → 1.6 from its layers"). Layers that give no value (a
 * material without its conductivity) keep the stored ones. Returns the elements changed, by id.
 */
export function refitDerivedFabricValues<E extends FabricElement & { id: string; name?: string }>(
  elements: readonly E[],
  arealHeatCapacity: ArealHeatCapacityInput,
  materialsById?: Map<string, MaterialRow>,
): { changed: Record<string, E>; lines: string[] } {
  const changed: Record<string, E> = {};
  const lines: string[] = [];
  const same = (a: unknown, b: unknown) => {
    const [x, y] = [finite(a), finite(b)];
    return x !== undefined && y !== undefined ? Math.abs(x - y) <= 1e-6 : a === b;
  };
  for (const element of elements) {
    const extra = element.extra_json;
    if (!extra || typeof extra !== 'object' || Array.isArray(extra)) continue;
    const record = extra as Record<string, unknown>;
    // Layers that a typed U-value set aside come back when it is cleared. Until then the element has only the heat capacity
    // and the class of theirs that it still holds.
    const isAside = !record.vulcan_assembly_v1;
    const key = isAside ? ASSEMBLY_SET_ASIDE_KEY : 'vulcan_assembly_v1';
    const applied = parseVulcanAssemblyV1FromExtraJson({ vulcan_assembly_v1: record[key] });
    const fabric = elementAssemblyFabric(element, applied)?.fabric;
    if (!fabric) continue;
    const held = isAside ? layerWrittenFields(record) : null;
    const next: Record<string, unknown> = { ...record };
    const changes: string[] = [];
    const write = (field: string, label: string, value: unknown) => {
      if (held && !held.includes(field)) return;
      if (record[field] !== undefined && !same(record[field], value)) changes.push(openNoticeLine({ what: `${element.name ?? element.id} ${label}`, before: shownValue(record[field]), after: shownValue(value), why: 'its layers give it' }));
      next[field] = value;
    };
    if (element.type === 'BuildingElementGround') {
      for (const [field, label, value] of GROUND_VALUES) {
        const v = value(fabric);
        if (v !== null) write(field, label, v);
      }
    } else if (!isAside) {
      // Derived, not stored: dropped, and listed when they differed (the resistance only when the U-value did not).
      write('u_value', 'U-value', fabric.u_value);
      if (changes.length === 0) write('thermal_resistance_construction', 'construction resistance', fabric.thermal_resistance_construction);
      delete next.u_value;
      delete next.thermal_resistance_construction;
    }
    const areal = fabric.areal_heat_capacity;
    const envelope = record[key] as Record<string, unknown>;
    if (areal !== null) {
      const target = arealHeatCapacityWrite(arealHeatCapacity, element.type);
      const value = resolveFabricArealHeatCapacityForElement(areal, target);
      write('areal_heat_capacity', 'areal heat capacity', value);
      next[key] = {
        ...envelope,
        arealHeatCapacity_J_m2K: roundToTwoDecimals(areal),
        arealHeatCapacityWrittenToElement_J_m2K: target === 'number' ? value : arealHeatCapacityJPerM2KFromBand(value, target),
      };
    }
    const layers = applied?.assemblySnapshot?.layers;
    const known = materialsById && layers && new Map([...materialsById, ...ownMaterials(layers).map((own) => [own.id, own] as const)]);
    if (known && applied?.massDistributionClass && (isAside || record.mass_distribution_class === applied.massDistributionClass)
      && layers.every((layer) => layer.kind !== 'solid' || known.has(layer.materialId))) {
      const value = layersMassClass(layers, applied.assemblySnapshot!.pitchDegrees, known);
      // Layers that give none leave the class as the element's own, as `givenOnlyFields` has it.
      if (value) write('mass_distribution_class', 'mass distribution', value);
      next[key] = { ...(next[key] as object), massDistributionClass: value };
    }
    const nextEnvelope = next[key] as Record<string, unknown>;
    const unchanged = Object.keys({ ...record, ...next }).every((field) => field === key || same(record[field], next[field]))
      && same(envelope.arealHeatCapacity_J_m2K, nextEnvelope.arealHeatCapacity_J_m2K)
      && same(envelope.arealHeatCapacityWrittenToElement_J_m2K, nextEnvelope.arealHeatCapacityWrittenToElement_J_m2K)
      && envelope.massDistributionClass === nextEnvelope.massDistributionClass;
    if (unchanged) continue;
    changed[element.id] = { ...element, extra_json: next };
    lines.push(...changes);
  }
  return { changed, lines };
}

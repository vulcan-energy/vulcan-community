// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * Saved-assembly apply + fabric fingerprint helpers for multi-select construction UX.
 * Mirrors {@link AssemblyLayers} handleApply semantics per element pitch.
 */

import type {
  AssemblyElementMode,
  AssemblyExample,
  AssemblyLayer,
  ExternalDetailProfileLink,
  VulcanAssemblyV1Envelope,
} from './assemblyTypes';
import type { BundledAssemblyLibrary } from './assemblyLibrary';
import { roundToTwoDecimals } from '../geometry/constants';
import {
  ISO6946_DEFAULT_INVERTED_ROOF_F_TIMES_X,
  ISO6946_DEFAULT_UK_PRECIPITATION_HEATING_SEASON_MM_PER_DAY,
} from './iso6946AnnexF';
import {
  annexFEnvelopeInputs,
  collectCavityLayerIndices,
  resolveAnnexFPrimaryCavityLayerIndex,
  type AnnexFInputs,
} from './annexFCavity';
import { stableStringify } from './jsonTypes';
import {
  arealHeatCapacityJPerM2KFromBand,
  arealHeatCapacityWrite,
  normalizeAssemblyLayers,
  resolveFabricArealHeatCapacityForElement,
} from './assemblyCalculator';
import { toFhsMassDistributionClass } from './assemblyMassHeuristic';
import { layersFromLibraryAssembly, libraryElementTypeForMode, libraryWithOwnMaterials, ownMaterials, withLayerMaterialProperties } from './assemblyUserLibrary';
import { shouldUseHeatedAdjacentHalfConstructionFabric } from './assemblyMaterialFabric';
import { parseVulcanAssemblyV1FromExtraJson } from './assemblyAppliedUi';
import type { Element } from '../geometry/types';
import type { ArealHeatCapacityInput, ArealHeatCapacityScale } from '../../../geometry-editor-host/src/schemaPort';
import { getDefaultValueForElementField, type DefaultsLookup } from './defaultsCache';
import { classifyOpaqueFabricVariantFromElement } from './opaqueFabricVariant';
import {
  assemblyFabric,
  assemblyPitchDegForElement,
  elementFabricR,
  elementFabricU,
  inferOpaqueSubtype,
  lacksMaterial,
  layersMassClass,
  type AssemblyFabric,
} from './assemblyFabric';

export function isFabricAssemblyElement(el: Element): boolean {
  const t = el.type;
  return (
    t === 'BuildingElementOpaque' ||
    t === 'BuildingElementGround' ||
    t === 'BuildingElementAdjacentUnconditionedSpace_Simple' ||
    t === 'BuildingElementAdjacentConditionedSpace' ||
    t === 'BuildingElementPartyWall'
  );
}

export function assemblyElementMode(el: Element): AssemblyElementMode | null {
  const t = el.type;
  if (
    t === 'BuildingElementOpaque' ||
    t === 'BuildingElementGround' ||
    t === 'BuildingElementAdjacentUnconditionedSpace_Simple' ||
    t === 'BuildingElementAdjacentConditionedSpace' ||
    t === 'BuildingElementPartyWall'
  ) {
    return t as AssemblyElementMode;
  }
  return null;
}

export function libraryElementTypeForElement(el: Element): 'wall' | 'roof' | 'ground_floor' | null {
  const mode = assemblyElementMode(el);
  if (!mode) return null;
  return libraryElementTypeForMode(mode, inferOpaqueSubtype(el));
}

interface FabricDisplayValues {
  u: number | null;
  r: number | null;
  mass: string;
  /** Areal heat capacity κ″ from extra_json / assembly envelope, kJ/(m²·K); null if unknown. */
  arealHeat_kJ_m2K: number | null;
  assemblyLabel: string;
}

/** Fabric columns with project defaults filled in where extra_json has no value. */
export interface EffectiveFabricDisplay extends FabricDisplayValues {
  uIsDefault: boolean;
  rIsDefault: boolean;
  massIsDefault: boolean;
  arealIsDefault: boolean;
}

function numOrNull(v: unknown): number | null {
  return typeof v === 'number' && Number.isFinite(v) ? v : null;
}

function arealHeatCapacityJOrNull(v: unknown, scale: ArealHeatCapacityScale): number | null {
  return arealHeatCapacityJPerM2KFromBand(v, scale) ?? null;
}

/** Read current fabric numbers from element extra_json / envelope; a class is read on `scale`. */
function readFabricDisplayValues(el: Element, scale: ArealHeatCapacityScale): FabricDisplayValues {
  const ex = el.extra_json;
  const extra = ex && typeof ex === 'object' && !Array.isArray(ex) ? (ex as Record<string, unknown>) : {};
  const v = parseVulcanAssemblyV1FromExtraJson(ex);
  // A live build-up's U and R are its layers' (lib/assemblyFabric.ts); otherwise the stored ones.
  const u = elementFabricU(el) ?? null;
  const r = elementFabricR(el) ?? null;
  const massRaw = extra.mass_distribution_class ?? v?.massDistributionClass;
  const mass =
    typeof massRaw === 'string' && massRaw.length > 0
      ? toFhsMassDistributionClass(massRaw) ?? massRaw
      : '—';
  const ahcJ =
    arealHeatCapacityJOrNull(extra.areal_heat_capacity, scale) ??
    (v ? numOrNull(v.arealHeatCapacityWrittenToElement_J_m2K) : null) ??
    (v ? numOrNull(v.arealHeatCapacity_J_m2K) : null);
  const arealHeat_kJ_m2K = ahcJ != null ? ahcJ / 1000 : null;
  let assemblyLabel = '—';
  if (v?.assemblyId) {
    assemblyLabel = String(v.assemblyId);
  }
  return {
    u: u,
    r: r,
    mass,
    arealHeat_kJ_m2K,
    assemblyLabel,
  };
}

function strMass(raw: unknown): string {
  return typeof raw === 'string' && raw.length > 0 ? raw : '—';
}

/**
 * Values shown in the construction table: explicit extra_json / envelope first, else
 * the same project defaults the Advanced Element Editor uses ({@link getDefaultValueForElementField}).
 * Grouping still uses {@link fabricGroupKey} / {@link readFabricDisplayValues} only.
 */
export function effectiveFabricDisplayValues(
  el: Element,
  scale: ArealHeatCapacityScale,
  defaultsLookup?: Pick<DefaultsLookup, 'getDefaultValueForElementField'>,
): EffectiveFabricDisplay {
  const cur = readFabricDisplayValues(el, scale);
  const t = el.type;
  const getDefault = defaultsLookup?.getDefaultValueForElementField ?? getDefaultValueForElementField;

  if (
    t !== 'BuildingElementOpaque' &&
    t !== 'BuildingElementGround' &&
    t !== 'BuildingElementAdjacentUnconditionedSpace_Simple' &&
    t !== 'BuildingElementAdjacentConditionedSpace' &&
    t !== 'BuildingElementPartyWall'
  ) {
    return {
      ...cur,
      uIsDefault: false,
      rIsDefault: false,
      massIsDefault: false,
      arealIsDefault: false,
    };
  }

  let defU: unknown;
  let defR: unknown;
  let defMass: unknown;
  let defAreal: unknown;

  if (t === 'BuildingElementGround') {
    defU = getDefault('u_value', t);
    defR = getDefault('thermal_resistance_floor_construction', t);
    defMass = getDefault('mass_distribution_class', t);
    defAreal = getDefault('areal_heat_capacity', t);
  } else {
    const opaqueFabricVariant =
      t === 'BuildingElementOpaque'
        ? classifyOpaqueFabricVariantFromElement(el as unknown as Record<string, unknown>)
        : undefined;
    defU = getDefault('u_value', t, opaqueFabricVariant);
    defR = getDefault('thermal_resistance_construction', t, opaqueFabricVariant);
    defMass = getDefault('mass_distribution_class', t, opaqueFabricVariant);
    defAreal = getDefault('areal_heat_capacity', t, opaqueFabricVariant);
  }

  const pickNum = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
  const uMerged = cur.u ?? pickNum(defU);
  const rMerged = cur.r ?? pickNum(defR);
  const massMerged = cur.mass !== '—' ? cur.mass : strMass(defMass);
  const defArealJ = arealHeatCapacityJOrNull(defAreal, scale);
  const arealMerged =
    cur.arealHeat_kJ_m2K ?? (defArealJ != null ? defArealJ / 1000 : null);

  return {
    u: uMerged,
    r: rMerged,
    mass: massMerged,
    arealHeat_kJ_m2K: arealMerged,
    assemblyLabel: cur.assemblyLabel,
    uIsDefault: cur.u == null && uMerged != null,
    rIsDefault: cur.r == null && rMerged != null,
    massIsDefault: cur.mass === '—' && massMerged !== '—',
    arealIsDefault: cur.arealHeat_kJ_m2K == null && arealMerged != null,
  };
}

export interface SavedAssemblyComputation {
  patch: Record<string, unknown>;
  preview: { u: number; r: number; mass: string; arealHeat_kJ_m2K: number | null };
  errors: string[];
}

export interface ComputePatchFromSavedAssemblyOptions {
  /** The target's areal heat capacity input; absent, the element takes the rounded number. */
  arealHeatCapacity?: ArealHeatCapacityInput;
  groundFloorType?: string | null;
  /** A roof takes the inverted-roof correction. */
  isRoof?: boolean;
}

/** What this host says when it cannot work out a build-up's U-value (no Rust calculator registered). */
export const NO_ASSEMBLY_FABRIC_CALCULATOR = 'The U-value from layers is not available in this app.';

const DEFAULT_ANNEX_F_INPUTS: AnnexFInputs = {
  nf: 0,
  chi: 0,
  invertedRoof: false,
  pMm: ISO6946_DEFAULT_UK_PRECIPITATION_HEATING_SEASON_MM_PER_DAY,
  fTimesX: ISO6946_DEFAULT_INVERTED_ROOF_F_TIMES_X,
};

export interface LayersApplyInput extends ComputePatchFromSavedAssemblyOptions {
  /** The assessor removed a layer: what is left stays on the element with its errors, and with no values. */
  keepsErrors?: boolean;
  layers: AssemblyLayer[];
  library: BundledAssemblyLibrary;
  elementMode: AssemblyElementMode;
  pitchDeg: number;
  assemblyId: string;
  /** With several cavities, the one the air-void correction counts on. */
  primaryCavityLayerIndex?: number | null;
  annex?: AnnexFInputs;
  externalDetailProfile?: ExternalDetailProfileLink | null;
}

export interface LayersApplyResult {
  /** The element patch; null with errors, but for layers that lack a material or that `keepsErrors` keeps: those stay on the element with no values. */
  patch: Record<string, unknown> | null;
  fabric: AssemblyFabric | null;
  massDistributionClass: string | undefined;
  /** The element's areal heat capacity, kJ/(m²·K), two decimals. */
  arealHeat_kJ_m2K: number | null;
  errors: string[];
}

/**
 * The patch layers make on an element: the build-up (`vulcan_assembly_v1`) with its inputs, and the
 * values the editor writes from it (heat capacity, mass class; a ground floor's resistances, which
 * its floor calculation reads). A wall's, roof's or partition's U-value and resistance are derived
 * from the layers (`lib/assemblyFabric.ts`), so the patch clears stored ones.
 */
export function computeLayersApply(input: LayersApplyInput): LayersApplyResult {
  const { layers, elementMode, pitchDeg } = input;
  const library = libraryWithOwnMaterials(input.library, ownMaterials(layers));
  const ground = elementMode === 'BuildingElementGround';
  const suspended = ground && input.groundFloorType === 'Suspended_floor';
  const arealWrite = input.arealHeatCapacity ? arealHeatCapacityWrite(input.arealHeatCapacity, elementMode) : 'number';
  const primary = resolveAnnexFPrimaryCavityLayerIndex(layers, input.primaryCavityLayerIndex ?? null);
  const envelope: VulcanAssemblyV1Envelope = {
    schemaVersion: 1,
    assemblyId: input.assemblyId,
    assemblySnapshot: {
      layers: withLayerMaterialProperties(layers, library.materialsById),
      pitchDegrees: pitchDeg,
      elementMode,
      ...(collectCavityLayerIndices(layers).length > 1 ? { annexFPrimaryCavityLayerIndex: primary } : {}),
      ...(input.externalDetailProfile ? { externalDetailProfile: input.externalDetailProfile } : {}),
    },
    appliedAt: new Date().toISOString(),
  };
  const annexInputs = input.annex ?? DEFAULT_ANNEX_F_INPUTS;
  const annexF = annexFEnvelopeInputs(layers, library.cavityRows, primary, annexInputs);
  if (annexF) envelope.annexF_v1 = annexF;
  const failed = (errors: string[]): LayersApplyResult =>
    ({ patch: null, fabric: null, massDistributionClass: undefined, arealHeat_kJ_m2K: null, errors });
  const result = assemblyFabric(envelope, {
    elementType: elementMode,
    pitch: pitchDeg,
    isRoof: input.isRoof ?? false,
    floorType: ground ? input.groundFloorType : undefined,
  });
  if (!result) return failed([NO_ASSEMBLY_FABRIC_CALCULATOR]);
  const { fabric, errors } = result;
  if (!fabric && !input.keepsErrors && !lacksMaterial(layers)) return failed(errors);

  const massDistributionClass = fabric ? layersMassClass(layers, pitchDeg, library.materialsById) : undefined;
  envelope.massDistributionClass = massDistributionClass;
  const arealElementValue = resolveFabricArealHeatCapacityForElement(fabric?.areal_heat_capacity, arealWrite);
  const arealElementJ = arealWrite === 'number' ? arealElementValue as number | undefined : arealHeatCapacityJPerM2KFromBand(arealElementValue, arealWrite);
  if (fabric?.areal_heat_capacity != null) envelope.arealHeatCapacity_J_m2K = roundToTwoDecimals(fabric.areal_heat_capacity);
  if (arealElementJ != null) envelope.arealHeatCapacityWrittenToElement_J_m2K = arealElementJ;
  const common = {
    mass_distribution_class: massDistributionClass,
    areal_heat_capacity: arealElementValue, // undefined clears a stale value (no ρ/c)
    vulcan_assembly_v1: envelope,
  };
  let patch: Record<string, unknown>;
  if (ground && !fabric) {
    patch = { thermal_resistance_floor_construction: undefined, ...(suspended ? { thermal_resist_insul: undefined } : {}), ...common };
  } else if (ground && fabric) {
    envelope.thermalResistanceConstruction_m2K_W = fabric.thermal_resistance_construction;
    if (suspended && fabric.thermal_resist_insul != null) envelope.thermalResistanceGroundInsulation_m2K_W = fabric.thermal_resist_insul;
    if (fabric.height_upper_surface != null) envelope.suspendedHeightUpperSurfaceM = fabric.height_upper_surface;
    patch = {
      thermal_resistance_floor_construction: fabric.thermal_resistance_construction,
      ...(suspended && fabric.thermal_resist_insul != null ? { thermal_resist_insul: fabric.thermal_resist_insul } : {}),
      ...(fabric.height_upper_surface != null ? { height_upper_surface: fabric.height_upper_surface } : {}),
      ...common,
    };
  } else {
    patch = {
      // Derived from the layers, not stored: an apply clears stale ones.
      u_value: undefined,
      thermal_resistance_construction: undefined,
      construction_basis: shouldUseHeatedAdjacentHalfConstructionFabric(elementMode) ? 'half' : 'full',
      // The layers give the party wall's half U and R: a typed whole-wall or interpreted U goes.
      ...(elementMode === 'BuildingElementPartyWall'
        ? { u_value_interpretation: 'half_construction', u_value_whole_wall: undefined, u_value_interpreted_value: undefined } : {}),
      ...common,
      wall_layers: undefined, // an existing wall's edited age band rows: the build-up replaces them
    };
  }
  return {
    patch,
    fabric: fabric ?? null,
    massDistributionClass,
    arealHeat_kJ_m2K: arealElementJ != null ? Math.round((arealElementJ / 1000) * 100) / 100 : null,
    errors: fabric ? [] : errors,
  };
}

/** The `assemblyId` of layers the assessor entered or edited: every such element has this one id, so it does not tell them apart. */
export const OWN_LAYERS_ID = 'calculator:layered';

/** What an applied build-up was made from: its layers, and the corrections beside them. */
export function envelopeInputs(envelope: VulcanAssemblyV1Envelope | null | undefined): {
  layers: AssemblyLayer[]; primaryCavityLayerIndex: number | null; annex: AnnexFInputs;
} {
  const snapshot = envelope?.assemblySnapshot;
  const annex = envelope?.annexF_v1;
  return {
    layers: normalizeAssemblyLayers(snapshot?.layers ?? []).map((layer, i) => (
      i === annex?.airVoidLayerIndex && annex.airVoidLevel !== undefined && layer.kind === 'cavity'
        ? { ...layer, annexFAirVoidLevelOverride: annex.airVoidLevel } : layer)),
    primaryCavityLayerIndex: snapshot && 'annexFPrimaryCavityLayerIndex' in snapshot
      ? snapshot.annexFPrimaryCavityLayerIndex ?? null : annex?.airVoidLayerIndex ?? null,
    annex: {
      nf: annex?.fastenerNf_per_m2 ?? DEFAULT_ANNEX_F_INPUTS.nf,
      chi: annex?.fastenerChi_W_per_m2K ?? DEFAULT_ANNEX_F_INPUTS.chi,
      invertedRoof: annex?.invertedRoof ?? DEFAULT_ANNEX_F_INPUTS.invertedRoof,
      pMm: annex?.p_mm_per_day ?? DEFAULT_ANNEX_F_INPUTS.pMm,
      fTimesX: annex?.f_times_x ?? DEFAULT_ANNEX_F_INPUTS.fTimesX,
    },
  };
}

/** What tells an element's layers from another's: what is in them. Undefined with none. */
export function layersIdentity(el: Pick<Element, 'extra_json'>): string | undefined {
  const envelope = parseVulcanAssemblyV1FromExtraJson(el.extra_json);
  if (!envelope) return undefined;
  const { layers, ...corrections } = envelopeInputs(envelope);
  const content = layers.map((layer) => (layer.kind === 'solid' && layer.repeatingBridges
    ? { ...layer, repeatingBridges: layer.repeatingBridges.map((bridge) => ({ ...bridge, id: '' })) } : layer));
  return stableStringify([content, corrections, envelope.assemblySnapshot?.externalDetailProfile?.profileId]);
}

/** The patch that gives `target` the layers of `source`, as if entered there; null where there are none or they do not fit it. */
export function copiedLayersPatch(
  source: Element,
  target: Element,
  library: BundledAssemblyLibrary | null,
  arealHeatCapacity: ArealHeatCapacityInput,
): Record<string, unknown> | null {
  const envelope = parseVulcanAssemblyV1FromExtraJson(source.extra_json);
  const elementMode = assemblyElementMode(target);
  if (!library || !envelope || !elementMode) return null;
  return computeLayersApply({
    ...envelopeInputs(envelope),
    library,
    elementMode,
    pitchDeg: assemblyPitchDegForElement(target),
    assemblyId: envelope.assemblyId,
    arealHeatCapacity,
    groundFloorType: target.type === 'BuildingElementGround' ? target.floor_type : null,
    isRoof: libraryElementTypeForElement(target) === 'roof',
    externalDetailProfile: envelope.assemblySnapshot?.externalDetailProfile,
  }).patch;
}

/** The patch a saved library row makes on an element ({@link computeLayersApply}). */
export function computePatchFromSavedAssembly(
  row: AssemblyExample,
  library: BundledAssemblyLibrary,
  elementMode: AssemblyElementMode,
  pitchDeg: number,
  options?: ComputePatchFromSavedAssemblyOptions,
): SavedAssemblyComputation {
  const applied = computeLayersApply({
    ...options,
    layers: layersFromLibraryAssembly(row, library.materialsById, library.cavityResistanceByType),
    library,
    elementMode,
    pitchDeg,
    assemblyId: row.id,
  });
  if (!applied.patch || !applied.fabric) {
    return { patch: applied.patch ?? {}, preview: { u: 0, r: 0, mass: '—', arealHeat_kJ_m2K: null }, errors: applied.errors };
  }
  return {
    patch: applied.patch,
    preview: {
      u: applied.fabric.u_value ?? 0,
      r: applied.fabric.thermal_resistance_construction,
      mass: applied.massDistributionClass ?? '—',
      arealHeat_kJ_m2K: applied.arealHeat_kJ_m2K,
    },
    errors: [],
  };
}

/**
 * The figure an option shows for one element: its U, or a ground floor's R_f (its U comes from the
 * ground calculation). Null when the row does not compute for it.
 */
export function libraryRowFigure(
  row: AssemblyExample,
  library: BundledAssemblyLibrary,
  mode: AssemblyElementMode,
  pitchDeg: number,
  options?: ComputePatchFromSavedAssemblyOptions,
): string | null {
  const saved = computePatchFromSavedAssembly(row, library, mode, pitchDeg, options);
  if (saved.errors.length > 0) return null;
  return mode === 'BuildingElementGround' ? `R_f ${saved.preview.r.toFixed(2)}` : saved.preview.u.toFixed(2);
}

export type CreationDefaultAssemblyIds = Partial<
  Record<'wall' | 'roof' | 'ground_floor', string>
>;

/** Stamp extra_json from Geometry Builder “default assembly” picks (new fabric elements only). */

/**
 * U-value (W/m²K) from a saved library assembly for an **exposed envelope** surface (not the
 * dwelling–buffer interface). Uses {@link BuildingElementOpaque} with pitch appropriate to the
 * catalog row’s `elementType` (wall 90°, roof 45°, ground 180°).
 */
export function computeUFromSavedAssembly(
  row: AssemblyExample,
  library: BundledAssemblyLibrary,
): { u: number | null; errors: string[] } {
  const mode: AssemblyElementMode = 'BuildingElementOpaque';
  const pitch =
    row.elementType === 'roof' ? 45 : row.elementType === 'ground_floor' ? 180 : 90;
  const comp = computePatchFromSavedAssembly(row, library, mode, pitch, { isRoof: row.elementType === 'roof' });
  if (comp.errors.length > 0) return { u: null, errors: comp.errors };
  const u = comp.preview.u;
  if (!(u > 0)) return { u: null, errors: ['Invalid U-value'] };
  return { u, errors: [] };
}

export function applyCreationDefaultAssemblyToElement(
  element: Element,
  args: {
    library: BundledAssemblyLibrary | null;
    ids: CreationDefaultAssemblyIds;
    arealHeatCapacity: ArealHeatCapacityInput;
  },
): Element {
  const { library, ids, arealHeatCapacity } = args;
  if (!library || !ids || Object.keys(ids).length === 0) return element;
  const mode = assemblyElementMode(element);
  if (!mode) return element;
  const libType = libraryElementTypeForElement(element);
  if (!libType) return element;
  const chosenId = ids[libType]?.trim();
  if (!chosenId) return element;
  const row = library.examples.find((e) => e.id === chosenId);
  if (!row || row.elementType !== libType) return element;
  const pitch = assemblyPitchDegForElement(element);
  const comp = computePatchFromSavedAssembly(row, library, mode, pitch, {
    arealHeatCapacity,
    groundFloorType: element.type === 'BuildingElementGround' ? element.floor_type : null,
    isRoof: libType === 'roof',
  });
  if (Object.keys(comp.patch).length === 0) return element;
  const prev =
    element.extra_json && typeof element.extra_json === 'object' && !Array.isArray(element.extra_json)
      ? (element.extra_json as Record<string, unknown>)
      : {};
  return {
    ...element,
    extra_json: { ...prev, ...comp.patch },
  };
}

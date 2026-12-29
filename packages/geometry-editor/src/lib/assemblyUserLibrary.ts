// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * Pure helpers for user-saved materials/assemblies (Phase 1b).
 * Workspace I/O lives in `assemblyLibrary.ts`.
 */

import { openNoticeLine } from './openNoticeLine';
import type { BundledAssemblyLibrary } from './assemblyLibrary';
import type {
  AssemblyElementMode,
  AssemblyExample,
  AssemblyLayer,
  CavityRow,
  ExternalDetailProfileLink,
  LayerMaterialProperties,
  MaterialRow,
} from './assemblyTypes';
import { buildAssemblyDisplayName } from './assemblyNaming';
import { floorMarksOf, migrateLegacyCavityLayer } from './assemblyCavityModel';
import { ASSEMBLY_SET_ASIDE_KEY } from './assemblyAppliedUi';

/**
 * Restore a saved or bundled library stack for either calculator or bulk apply. A layer whose material the
 * library lacks stays, with no material: the build-up gives no U-value until the assessor chooses one.
 */
export function layersFromLibraryAssembly(
  row: AssemblyExample,
  materialsById: Map<string, MaterialRow>,
  cavityResistanceByType: Map<string, number>,
): AssemblyLayer[] {
  const out: AssemblyLayer[] = [];
  for (const L of row.layers) {
    if (L.kind === 'solid') {
      const mid = L.materialId ?? '';
      out.push({
        kind: 'solid',
        materialId: materialsById.has(mid) ? mid : '',
        thickness_m: typeof L.thickness_m === 'number' && L.thickness_m > 0 ? L.thickness_m : 0.1,
        repeatingBridges: L.repeatingBridges?.map((bridge) => (
          materialsById.has(bridge.bridgeMaterialId) ? bridge : { ...bridge, bridgeMaterialId: '' })),
        ...floorMarksOf(L),
      });
    } else {
      const ct = L.cavityType ?? '';
      const r =
        (ct ? cavityResistanceByType.get(ct) : undefined) ??
        (typeof L.fixedResistance_m2K_W === 'number' ? L.fixedResistance_m2K_W : 0.18);
      out.push(
        migrateLegacyCavityLayer({
          kind: 'cavity',
          cavityType: ct || undefined,
          ...(r > 0 ? { fixedResistance_m2K_W: r } : {}),
          ventilation: L.ventilation,
          gap_thickness_m: L.gap_thickness_m,
          surface_emissivity: L.surface_emissivity,
          annexFAirVoidLevelOverride: L.annexFAirVoidLevelOverride,
          ...floorMarksOf(L),
        }),
      );
    }
  }
  return out;
}

const MATERIAL_PROPERTY_KEYS = ['lambda_W_mK', 'density_kg_m3', 'specific_heat_J_kg_K', 'volumetric_heat_capacity_MJ_m3K'] as const;

const OWN_MATERIAL_ID_PREFIX = 'user:mat:';
export const isOwnMaterialId = (id: string): boolean => id.startsWith(OWN_MATERIAL_ID_PREFIX);

/** The thermal properties that a material, or a layer, states. */
function statedProperties(from: LayerMaterialProperties): LayerMaterialProperties {
  return Object.fromEntries(MATERIAL_PROPERTY_KEYS.flatMap((key) =>
    typeof from[key] === 'number' ? [[key, from[key]]] : [])) as LayerMaterialProperties;
}

/** What a layer stores of its material: its properties, and what an own one says of itself. */
function materialProperties(material: MaterialRow): LayerMaterialProperties {
  return {
    ...statedProperties(material),
    ...(isOwnMaterialId(material.id) ? {
      material_name: material.name,
      ...(material.insulation ? { material_insulation: material.insulation } : {}),
    } : {}),
  };
}

/** `row` with exactly its material's properties: a library material's replace the ones it had. */
export function withProperties<T extends LayerMaterialProperties>(row: T, material: MaterialRow | undefined): T {
  if (!material) return row;
  const out = { ...row };
  for (const key of [...MATERIAL_PROPERTY_KEYS, 'material_name', 'material_insulation'] as const) delete out[key];
  return { ...out, ...materialProperties(material) };
}

/**
 * The layers with each layer's and bridge's material properties from the library, as the build-up
 * stores them. A material the library lacks keeps the properties the layer already states.
 */
export function withLayerMaterialProperties(
  layers: AssemblyLayer[],
  materialsById: Map<string, MaterialRow>,
): AssemblyLayer[] {
  return layers.map((layer) => {
    if (layer.kind !== 'solid') return layer;
    const solid = withProperties(layer, materialsById.get(layer.materialId));
    return layer.repeatingBridges?.length
      ? { ...solid, repeatingBridges: layer.repeatingBridges.map((b) => withProperties(b, materialsById.get(b.bridgeMaterialId))) }
      : solid;
  });
}

/** The own materials that the layers and their bridges carry. */
export function ownMaterials(layers: readonly AssemblyLayer[]): MaterialRow[] {
  return layers.flatMap((layer) => (layer?.kind !== 'solid' ? [] : [
    { ...layer, id: layer.materialId },
    ...(layer.repeatingBridges ?? []).map((bridge) => ({ ...bridge, id: bridge.bridgeMaterialId })),
  ])).flatMap((row) => {
    const { id, material_name: name, material_insulation: insulation, lambda_W_mK } = row;
    return id && isOwnMaterialId(id) && name !== undefined && lambda_W_mK !== undefined
      ? [{ id, name, shortName: name, ...(insulation ? { insulation } : {}), ...statedProperties(row), lambda_W_mK }] : [];
  });
}

/** The library with the own materials that a build-up or a model carries, so that each reader finds them in any workspace. */
export function libraryWithOwnMaterials(library: BundledAssemblyLibrary, own: readonly MaterialRow[]): BundledAssemblyLibrary {
  return own.length ? { ...library, materialsById: new Map([...library.materialsById, ...own.map((m) => [m.id, m] as const)]) } : library;
}

/**
 * An own material of these values. The id comes from all of them, so one name with two λ is two materials, and the
 * thermal bridge calculator, which knows a material by its id, keeps them apart.
 */
export function ownMaterial(material: Pick<MaterialRow, 'name' | 'insulation' | 'lambda_W_mK'> & LayerMaterialProperties): MaterialRow {
  const { name, insulation, lambda_W_mK } = material;
  const own = { name, insulation, ...statedProperties(material), lambda_W_mK };
  return { ...own, id: `${OWN_MATERIAL_ID_PREFIX}${fnv1aHex16(JSON.stringify(own))}`, shortName: name };
}

/** `row` with its material's properties when it states none, and those of a library material when they are corrected for the same λ. An own material is as the model states it. */
function filled<T extends LayerMaterialProperties>(row: T, material: MaterialRow | undefined): T {
  const isCorrected = !!material && !isOwnMaterialId(material.id) && row.lambda_W_mK === material.lambda_W_mK && MATERIAL_PROPERTY_KEYS.some((key) => row[key] !== material[key]);
  return row.lambda_W_mK === undefined || isCorrected ? withProperties(row, material) : row;
}

const lambdasIn = (extra: Record<string, unknown>) => JSON.stringify(extra).split('"lambda_W_mK"').length;

/** A stored build-up (`vulcan_assembly_v1` or one set aside) with its layers' material properties from the library (`filled`). */
function filledEnvelope(envelope: unknown, materialsById: Map<string, MaterialRow>): unknown {
  const layers = (envelope as { assemblySnapshot?: { layers?: unknown } } | null)?.assemblySnapshot?.layers;
  if (!Array.isArray(layers)) return envelope;
  const next = (layers as AssemblyLayer[]).map((layer) => {
    if (layer?.kind !== 'solid') return layer;
    const solid = filled(layer, materialsById.get(layer.materialId));
    return layer.repeatingBridges?.length
      ? { ...solid, repeatingBridges: layer.repeatingBridges.map((b) => filled(b, materialsById.get(b.bridgeMaterialId))) }
      : solid;
  });
  if (JSON.stringify(next) === JSON.stringify(layers)) return envelope;
  const e = envelope as { assemblySnapshot: Record<string, unknown> };
  return { ...e, assemblySnapshot: { ...e.assemblySnapshot, layers: next } };
}

/**
 * Saved models from before the build-up stored its materials' properties: each layer and bridge
 * that states none takes them from the workspace library, so the model carries what its U-value is
 * worked out from. A material the library lacks stays without; the element keeps its stored U-value
 * and resistance. Returns the elements changed, by id, and one notice line for each that lacked them.
 * A layer whose library material has another density or specific heat now takes it: `refitDerivedFabricValues`
 * lists the heat capacity that it changes.
 */
export function fillLayerMaterialProperties<E extends { id: string; name?: string; extra_json?: unknown }>(
  elements: readonly E[],
  materialsById: Map<string, MaterialRow>,
): { changed: Record<string, E>; lines: string[] } {
  const changed: Record<string, E> = {};
  const lines: string[] = [];
  for (const element of elements) {
    const extra = element.extra_json;
    if (!extra || typeof extra !== 'object' || Array.isArray(extra)) continue;
    const record = extra as Record<string, unknown>;
    let next = record;
    for (const key of ['vulcan_assembly_v1', ASSEMBLY_SET_ASIDE_KEY]) {
      if (record[key] === undefined) continue;
      const envelope = filledEnvelope(record[key], materialsById);
      if (envelope !== record[key]) next = { ...next, [key]: envelope };
    }
    if (next === record) continue;
    changed[element.id] = { ...element, extra_json: next };
    if (lambdasIn(next) > lambdasIn(record)) lines.push(openNoticeLine({ what: `${element.name ?? element.id} build-up`, after: "filled in with the library's material values", why: 'an earlier version saved the build-up without them' }));
  }
  return { changed, lines };
}

function round6(n: number): number {
  return Math.round(n * 1e6) / 1e6;
}

/** Stable JSON for hashing and dedupe: layer stack + mode + wall/roof/ground classification. */
export function canonicalUserAssemblyJson(
  layers: AssemblyLayer[],
  elementMode: AssemblyElementMode,
  libraryElementType: 'wall' | 'roof' | 'ground_floor',
  externalDetailProfile?: ExternalDetailProfileLink | null,
): string {
  const layerPayload = layers.map((l) => {
    if (l.kind === 'solid') {
      const base: Record<string, unknown> = {
        kind: 'solid' as const,
        materialId: l.materialId,
        thickness_m: round6(l.thickness_m),
      };
      if (l.repeatingBridges && l.repeatingBridges.length > 0) {
        base.repeatingBridges = l.repeatingBridges.map((b) => ({
          id: b.id,
          bridgeMaterialId: b.bridgeMaterialId,
          definition: b.definition,
        }));
      }
      return base;
    }
    return {
      kind: 'cavity' as const,
      cavityType: l.cavityType,
      ...(typeof l.fixedResistance_m2K_W === 'number' ? { fixedResistance_m2K_W: round6(l.fixedResistance_m2K_W) } : {}),
      ...(l.ventilation ? { ventilation: l.ventilation } : {}),
      ...(typeof l.gap_thickness_m === 'number' ? { gap_thickness_m: round6(l.gap_thickness_m) } : {}),
      ...(l.surface_emissivity ? { surface_emissivity: l.surface_emissivity } : {}),
      ...(l.annexFAirVoidLevelOverride !== undefined
        ? { annexFAirVoidLevelOverride: l.annexFAirVoidLevelOverride }
        : {}),
    };
  });
  return JSON.stringify({
    elementMode,
    libraryElementType,
    ...(externalDetailProfile?.source && externalDetailProfile.profileId
      ? {
          externalDetailProfile: {
            source: externalDetailProfile.source,
            profileId: externalDetailProfile.profileId,
          },
        }
      : {}),
    layers: layerPayload,
  });
}

/** 16 hex chars from two 32-bit hashes — stable, sync, good enough for workspace ids. */
export function fnv1aHex16(input: string): string {
  let h = 2166136261;
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  const a = h >>> 0;
  let h2 = 5381;
  for (let i = 0; i < input.length; i++) {
    h2 = (h2 * 33) ^ input.charCodeAt(i);
  }
  const b = h2 >>> 0;
  return a.toString(16).padStart(8, '0') + b.toString(16).padStart(8, '0');
}

export function userAssemblyIdFromCanonical(canonicalJson: string): string {
  return `user:asm:${fnv1aHex16(canonicalJson)}`;
}

/** @deprecated Use `buildAssemblyDisplayName` from `assemblyNaming.ts`. */
export function assemblyDisplayName(
  layers: AssemblyLayer[],
  materialsById: Map<string, MaterialRow>,
  cavityRows: CavityRow[],
): string {
  return buildAssemblyDisplayName(layers, materialsById, cavityRows);
}

export function libraryElementTypeForMode(
  mode: AssemblyElementMode,
  opaqueSubtype: 'wall' | 'roof',
): 'wall' | 'roof' | 'ground_floor' {
  if (mode === 'BuildingElementGround') return 'ground_floor';
  if (mode === 'BuildingElementOpaque') return opaqueSubtype;
  if (mode === 'BuildingElementAdjacentConditionedSpace') return opaqueSubtype;
  if (mode === 'BuildingElementPartyWall') return 'wall';
  return 'wall';
}

export function buildUserAssemblyExample(
  layers: AssemblyLayer[],
  elementMode: AssemblyElementMode,
  libraryElementType: 'wall' | 'roof' | 'ground_floor',
  materialsById: Map<string, MaterialRow>,
  cavityRows: CavityRow[],
  externalDetailProfile?: ExternalDetailProfileLink | null,
): AssemblyExample {
  const canonical = canonicalUserAssemblyJson(layers, elementMode, libraryElementType, externalDetailProfile);
  const id = userAssemblyIdFromCanonical(canonical);
  const name = buildAssemblyDisplayName(layers, materialsById, cavityRows);
  const layerJson = layers.map((L) => {
    if (L.kind === 'solid') {
      return {
        kind: 'solid' as const,
        materialId: L.materialId,
        thickness_m: round6(L.thickness_m),
        ...floorMarksOf(L),
        ...(L.repeatingBridges?.length
          ? { repeatingBridges: L.repeatingBridges.map((b) => ({ id: b.id, bridgeMaterialId: b.bridgeMaterialId, definition: b.definition })) }
          : {}),
      };
    }
    return {
      kind: 'cavity' as const,
      cavityType: L.cavityType,
      ...(typeof L.fixedResistance_m2K_W === 'number' ? { fixedResistance_m2K_W: round6(L.fixedResistance_m2K_W) } : {}),
      ...(L.ventilation ? { ventilation: L.ventilation } : {}),
      ...(typeof L.gap_thickness_m === 'number' ? { gap_thickness_m: round6(L.gap_thickness_m) } : {}),
      ...(L.surface_emissivity ? { surface_emissivity: L.surface_emissivity } : {}),
      ...(L.annexFAirVoidLevelOverride !== undefined
        ? { annexFAirVoidLevelOverride: L.annexFAirVoidLevelOverride }
        : {}),
      ...floorMarksOf(L),
    };
  });
  return {
    id,
    name,
    elementType: libraryElementType,
    layers: layerJson,
    sourceType: 'user',
    ...(externalDetailProfile ? { externalDetailProfile } : {}),
  };
}

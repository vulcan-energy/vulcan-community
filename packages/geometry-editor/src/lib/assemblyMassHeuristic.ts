// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * Suggested HEM `mass_distribution_class` from a layered stack (inside → outside).
 *
 * Definitions match **HEM-TP-07** (*Calculating thermal mass within the Home Energy Model*),
 * which aligns with BS EN ISO 52016-1:2017 / input field semantics:
 *
 * - **I** — Mass concentrated on internal side: external thermal insulation (main mass near
 *   the inside surface), or equivalent.
 * - **E** — Mass concentrated on external side: internal thermal insulation (main mass near
 *   the outside surface), or equivalent.
 * - **IE** — Mass divided internal and external: thermal insulation **between** two main mass
 *   components, or equivalent.
 * - **D** — Mass equally distributed: uninsulated construction, heavy/lightweight concrete, or
 *   lightweight construction with negligible mass, or equivalent.
 * - **M** — Mass concentrated **inside** (mid-construction): both internal and external
 *   insulation (main mass near the centre), or equivalent.
 *
 * TP-07 gives the classes in words, with no limit for a "main mass component". Vulcan's own limit: the layers on one
 * side of the insulation are one when their heat capacity is more than the lightest areal heat capacity class, which is
 * "light board or plastic" in TP-07 (`README_THERMAL_PROPERTIES.md` of the assembly library).
 */

import fabricValues from '../../../../crates/vulcan-model-transform/src/fabric_values.json';
import type { AssemblyLayer, MaterialRow } from './assemblyTypes';

/** Legacy/internal short codes used by the heuristic and older saved data. */
export type MassDistributionClassSuggestion = 'D' | 'I' | 'E' | 'IE' | 'M';

/** FHS-facing enum labels required by the current schema. */
export type FhsMassDistributionClass =
  | 'I: Mass concentrated at internal side'
  | 'E: Mass concentrated at external side'
  | 'IE: Mass divided over internal and external side'
  | 'D: Mass equally distributed'
  | 'M: Mass concentrated inside';

const FHS_MASS_DISTRIBUTION_CLASS_BY_CODE: Record<
  MassDistributionClassSuggestion,
  FhsMassDistributionClass
> = {
  I: 'I: Mass concentrated at internal side',
  E: 'E: Mass concentrated at external side',
  IE: 'IE: Mass divided over internal and external side',
  D: 'D: Mass equally distributed',
  M: 'M: Mass concentrated inside',
};

const FHS_MASS_DISTRIBUTION_CLASS_VALUES = new Set<FhsMassDistributionClass>(
  Object.values(FHS_MASS_DISTRIBUTION_CLASS_BY_CODE),
);

export function toFhsMassDistributionClass(
  value: string | null | undefined,
): FhsMassDistributionClass | undefined {
  if (!value) return undefined;
  const trimmed = value.trim();
  if (!trimmed) return undefined;
  if (FHS_MASS_DISTRIBUTION_CLASS_VALUES.has(trimmed as FhsMassDistributionClass)) {
    return trimmed as FhsMassDistributionClass;
  }
  const legacyCode = trimmed.toUpperCase() as MassDistributionClassSuggestion;
  return FHS_MASS_DISTRIBUTION_CLASS_BY_CODE[legacyCode];
}

/**
 * The form extra_json values are stored and saved in, whoever wrote them (a file, a preset, a
 * snippet): a mass distribution class code ("IE") as its label, and a number typed as text
 * ("90000") as the number it says. Open and Save both apply it, so a file this build saved opens
 * unchanged. Returns `extra` itself when nothing changes.
 */
export function storedExtraJsonForm<T extends Record<string, unknown>>(extra: T): T {
  const mass = typeof extra.mass_distribution_class === 'string' ? toFhsMassDistributionClass(extra.mass_distribution_class) : undefined;
  const capacity = typeof extra.areal_heat_capacity === 'string' && /^\s*\d+(\.\d+)?\s*$/.test(extra.areal_heat_capacity)
    ? Number(extra.areal_heat_capacity) : undefined;
  if ((mass === undefined || mass === extra.mass_distribution_class) && capacity === undefined) return extra;
  return { ...extra, ...(mass !== undefined ? { mass_distribution_class: mass } : {}), ...(capacity !== undefined ? { areal_heat_capacity: capacity } : {}) };
}

/** TP-07 heuristic output → exact FHS enum string (envelope / persisted fields). */
export function fhsMassDistributionFromSuggestion(code: MassDistributionClassSuggestion): FhsMassDistributionClass {
  return FHS_MASS_DISTRIBUTION_CLASS_BY_CODE[code];
}

/** Layers up to this heat capacity have negligible mass, J/(m²·K). */
const NEGLIGIBLE_J_M2K = fabricValues.areal_heat_capacity.surface[0]!;

/** Whether a λ is that of insulation in a library category: `fabric_values.json`. */
export const isInsulationLambda = (lambda: number, category: string | undefined): boolean =>
  lambda > 0 && (lambda < fabricValues.insulation.lambda_below || (category === 'gravels_beddings' && lambda <= fabricValues.insulation.beddings_max));

const INSULATION_TYPES = [...Object.keys(fabricValues.insulation_types.library_ids), 'Other'];
export const NOT_INSULATION = 'Not an insulation';

/** What an own material with this λ can be, of which the assessor states one: nothing to state above that of insulation boards. */
export const insulationChoices = (lambda: number): string[] =>
  isInsulationLambda(lambda, undefined) ? INSULATION_TYPES : isInsulationLambda(lambda, 'gravels_beddings') ? [...INSULATION_TYPES, NOT_INSULATION] : [];

/** The type of insulation of a library material that is one. */
export const insulationTypeOf = (id: string): string =>
  Object.entries<string[]>(fabricValues.insulation_types.library_ids).find(([, ids]) => ids.includes(id))?.[0] ?? 'Other';

/** Whether a material is insulation: it states a type, or its λ is that of one. */
export const isInsulation = (mat: MaterialRow | undefined): boolean =>
  !!mat && (mat.insulation !== undefined || isInsulationLambda(mat.lambda_W_mK, mat.category));

/** A material's heat capacity, J/(m³·K), as `volumetric_heat_capacity` in `assembly_u_value.rs`; undefined where it states none. */
function volumetricHeatCapacity(mat: MaterialRow | undefined): number | undefined {
  if (mat?.volumetric_heat_capacity_MJ_m3K) return mat.volumetric_heat_capacity_MJ_m3K * 1e6;
  return mat?.density_kg_m3 && mat.specific_heat_J_kg_K ? mat.density_kg_m3 * mat.specific_heat_J_kg_K : undefined;
}

/** The class of the layers; undefined where a layer beside the insulation has a heat capacity that is not known. */
export function suggestMassDistributionClass(
  layers: AssemblyLayer[],
  materialsById: Map<string, MaterialRow>,
): MassDistributionClassSuggestion | undefined {
  const solids = layers.flatMap((layer) => (layer.kind === 'solid' ? [{ ...layer, material: materialsById.get(layer.materialId) }] : []));
  const insulation = solids.map(({ material }) => isInsulation(material));
  const [first, last] = [insulation.indexOf(true), insulation.lastIndexOf(true)];
  if (first < 0) return 'D';

  let [inside, between, outside] = [0, 0, 0];
  for (const [i, { material, thickness_m }] of solids.entries()) {
    if (insulation[i]) continue;
    const capacity = volumetricHeatCapacity(material);
    if (capacity === undefined) return undefined;
    if (i < first) inside += capacity * thickness_m;
    else if (i > last) outside += capacity * thickness_m;
    else between += capacity * thickness_m;
  }
  const [massInside, massBetween, massOutside] = [inside, between, outside].map((capacity) => capacity > NEGLIGIBLE_J_M2K);
  if (massInside) return massOutside ? 'IE' : 'I';
  if (massOutside) return 'E';
  return massBetween ? 'M' : 'D';
}

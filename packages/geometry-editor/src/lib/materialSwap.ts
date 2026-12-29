// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

/** One material in the place of another, in an element, a drawing, a preset or a file of the library. */

import { insulationTypeOf, isInsulationLambda } from './assemblyMassHeuristic';
import type { LayerMaterialProperties, MaterialRow } from './assemblyTypes';
import { isOwnMaterialId, ownMaterial, withProperties } from './assemblyUserLibrary';

export type Swap = <T>(value: T) => T;
type Row = Record<string, unknown>;

const isRow = (value: unknown): value is Row => value !== null && typeof value === 'object' && !Array.isArray(value);

/**
 * `value` with each material of `changes` in the place of the one whose id is the key: a layer, a stud, a piece of a
 * drawing, a list of materials. It knows the places by their keys. The same object comes back where there is none. A λ
 * typed on a piece stays, and so does what a ψ was calculated from.
 */
function withMaterials(changes: ReadonlyMap<string, { was: MaterialRow; now: MaterialRow }>): Swap {
  const held = (id: unknown) => (typeof id === 'string' ? changes.get(id) : undefined);
  const swap = (value: unknown): unknown => {
    if (Array.isArray(value)) {
      const next = value.map(swap);
      return next.some((item, i) => item !== value[i]) ? next : value;
    }
    if (!isRow(value)) return value;
    const listed = held(value.id);
    if (listed && value.lambda_W_mK !== undefined) return listed.now;
    let next = value;
    for (const [key, entry] of Object.entries(value)) {
      const change = ['materialId', 'bridgeMaterialId', 'materialRef'].includes(key) ? held(entry) : undefined;
      const changed = change ? change.now.id : swap(entry);
      if (changed !== entry) next = { ...next, [key]: changed };
      if (change && value.lambda_W_mK !== undefined) {
        const { material_base: _base, material_category: _category, ...layer } = next;
        next = withProperties(layer, change.now);
      }
      if (change && key === 'materialRef' && value.conductivityWPerMK === change.was.lambda_W_mK) next = { ...next, conductivityWPerMK: change.now.lambda_W_mK };
    }
    return next;
  };
  return swap as Swap;
}

export const withMaterial = (was: MaterialRow, now: MaterialRow): Swap => withMaterials(new Map([[was.id, { was, now }]]));

/** An own material as Vulcan saved it until writer 43: with the library material that it started from, which said what it was. */
type LinkedMaterial = Partial<MaterialRow> & { base?: { id: string; lambda_W_mK: number } };

/** It states the insulation that it started from, while its own λ is that of insulation too. */
function withoutLink({ base, category, ...material }: LinkedMaterial): MaterialRow {
  const isInsulation = [base?.lambda_W_mK, material.lambda_W_mK].every((lambda) => isInsulationLambda(lambda ?? 0, category));
  return ownMaterial({ ...material as MaterialRow, insulation: isInsulation ? insulationTypeOf(base!.id) : material.insulation });
}

/**
 * The change of each own material in `value` that is linked to a library one (`LinkedMaterial`), wherever it is used. Its id
 * comes from its values, so it is another one, and two that differed only in the link are one.
 */
export function materialLinksOut(value: unknown): Swap {
  const changes = new Map<string, { was: MaterialRow; now: MaterialRow }>();
  const visit = (entry: unknown): void => {
    if (Array.isArray(entry)) return entry.forEach(visit);
    if (!isRow(entry)) return;
    const layer = entry as LayerMaterialProperties & { material_category?: string; material_base?: LinkedMaterial['base'] };
    const was = (layer.material_base
      ? { ...layer, id: entry.materialId ?? entry.bridgeMaterialId, name: layer.material_name, category: layer.material_category, insulation: layer.material_insulation, base: layer.material_base }
      : entry) as unknown as LinkedMaterial & MaterialRow;
    if (was.base && typeof was.id === 'string' && isOwnMaterialId(was.id) && was.name && was.lambda_W_mK > 0) changes.set(was.id, { was, now: withoutLink(was) });
    Object.values(entry).forEach(visit);
  };
  visit(value);
  return changes.size ? withMaterials(changes) : (same) => same;
}

/** A saved model, with the build-ups of its presets and the drawings of its junctions. */
export const materialLinksOutOnOpen = <T>(model: T): T => materialLinksOut(model)(model);

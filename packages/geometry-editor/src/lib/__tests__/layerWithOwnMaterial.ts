// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { insulationTypeOf, isInsulation } from '../assemblyMassHeuristic';
import type { AssemblyLayerSolid, MaterialRow } from '../assemblyTypes';
import { isOwnMaterialId, ownMaterial, withProperties } from '../assemblyUserLibrary';

/** The layer with an own material of these values. One of a library insulation states that type. */
export function layerWithOwnMaterial(layer: AssemblyLayerSolid, material: MaterialRow): AssemblyLayerSolid {
  const isLibraryInsulation = !isOwnMaterialId(material.id) && isInsulation(material);
  const own = ownMaterial(isLibraryInsulation ? { ...material, insulation: insulationTypeOf(material.id) } : material);
  return withProperties({ ...layer, materialId: own.id }, own);
}

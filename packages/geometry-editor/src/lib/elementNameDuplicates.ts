// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import type { Element } from '../geometry/types';

export const GLOBAL_ELEMENT_TYPES_FOR_NAME_SCOPE = new Set<Element['type']>([
  'WaterPipework',
  'Appliance',
  'HotWaterDemand',
  'ContextShading',
  'MechanicalVentilation',
  'Vents',
  'MechanicalVentilationDuctwork',
  'OnSiteGeneration',
  'ElectricBattery',
  'System',
]);

/** Why the store refuses `name` beside `others`, the elements that share its names (a zone's; for a global element, its type's). Null when it is free. */
export function nameTakenProblem(name: string, others: readonly Pick<Element, 'name'>[], isGlobal = false): string | null {
  return others.some((other) => other.name === name)
    ? `Element name "${name}" already exists${isGlobal ? ' for this type' : ' in this zone'}. Choose a different name.` : null;
}

/** Each element whose name an earlier element of its scope (its zone, or its type for a global element) has: a link by name cannot tell them apart. */
export function repeatedNameIds(elements: readonly Element[]): Set<string> {
  const seen = new Set<string>();
  return new Set(elements.flatMap((element) => {
    const name = element.name?.trim();
    if (!name || element.isPlaceholder) return [];
    const key = `${GLOBAL_ELEMENT_TYPES_FOR_NAME_SCOPE.has(element.type) ? `type:${element.type}` : `zone:${element.zoneId ?? ''}`}\0${name}`;
    if (seen.has(key)) return [element.id];
    seen.add(key);
    return [];
  }));
}

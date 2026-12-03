// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { isRecord } from './jsonTypes';
import { hiuTakesHeatNetwork } from './systemSchemaFlatten';

/**
 * Marks a heat network supply node (and its `factor`) that the form shows as the factors only, with
 * no "Energy supply ·" or "Factor ·" prefix on their rows (`systemAdvancedUischema.ts`).
 */
export const HEAT_NETWORK_FACTORS = 'x-vulcan-heat-network-factors';

/** The object form of a supply: the branch whose properties hold the network's `factor`. */
function factorBranch(node: Record<string, unknown>): Record<string, unknown> | undefined {
  const branches = [...(Array.isArray(node.oneOf) ? node.oneOf : []), ...(Array.isArray(node.anyOf) ? node.anyOf : [])];
  return branches.filter(isRecord).find((branch) => isRecord(branch.properties) && isRecord(branch.properties.factor));
}

/** The factors-only node for a supply `node` whose object form holds the network's `factor`. */
function factorsOnly(node: unknown): Record<string, unknown> | undefined {
  const branch = isRecord(node) ? factorBranch(node) : undefined;
  const factor = branch && isRecord(branch.properties) ? branch.properties.factor : undefined;
  return isRecord(factor)
    ? {
      type: 'object',
      [HEAT_NETWORK_FACTORS]: true,
      properties: { factor: { type: 'object', [HEAT_NETWORK_FACTORS]: true, required: factor.required, properties: factor.properties } },
    }
    : undefined;
}

/**
 * HEM:FHS takes a heat network's supply as the name of a model supply or as an object of its name, the
 * three factors the network declares and whether it exports. A model supply cannot hold a network's
 * factors (an FHS fuel is mains gas, electricity or LPG), so the form shows the factors only on a heat
 * pump's heat network source (`EnergySupply_heat_network`) and on a heat interface unit's `EnergySupply`.
 * A communal boiler or heat pump that is the network keeps its fuel picker. The converter names the supply
 * after the plant and makes it not export (`build_heat_network_supplies`, builder.rs). `plants` is the
 * row's `HeatSourceWet` data; returns `schema` itself when no plant has such a supply.
 */
export function withHeatNetworkFactorFields(schema: Record<string, unknown>, plants: Record<string, unknown>): Record<string, unknown> {
  const root = schema.properties;
  const inner = isRecord(root) ? root.HeatSourceWet : undefined;
  if (!isRecord(root) || !isRecord(inner) || !isRecord(inner.properties)) return schema;
  let changed = false;
  const nextPlants: Record<string, unknown> = {};
  for (const [name, node] of Object.entries(inner.properties)) {
    nextPlants[name] = node;
    if (!isRecord(node) || !isRecord(node.properties)) continue;
    const hiu = hiuTakesHeatNetwork(plants[name]);
    const properties = { ...node.properties };
    for (const key of ['EnergySupply_heat_network', ...(hiu ? ['EnergySupply'] : [])]) {
      const factors = factorsOnly(properties[key]);
      if (factors) properties[key] = factors;
    }
    if (Object.keys(properties).some((key) => properties[key] !== (node.properties as Record<string, unknown>)[key])) {
      nextPlants[name] = { ...node, properties };
      changed = true;
    }
  }
  return changed ? { ...schema, properties: { ...root, HeatSourceWet: { ...inner, properties: nextPlants } } } : schema;
}

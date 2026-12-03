// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { describe, expect, it } from 'vitest';
import { elementFullConstructionR } from '../assemblyFabric';
import { registerFakeAssemblyFabric } from './fakeAssemblyFabric';

registerFakeAssemblyFabric();

// 0.1 m of λ 0.5 and 0.1 m of λ 0.25: the whole construction's R is 0.6.
const envelope = {
  schemaVersion: 1,
  assemblyId: 'calculator:layered',
  appliedAt: '2026-11-22T00:00:00Z',
  assemblySnapshot: {
    layers: [0.5, 0.25].map((lambda) => ({ kind: 'solid', materialId: 'm', thickness_m: 0.1, lambda_W_mK: lambda })),
  },
};

describe('elementFullConstructionR', () => {
  it('is the whole construction for a layered party wall or partition, whose layers give half', () => {
    for (const type of ['BuildingElementPartyWall', 'BuildingElementAdjacentConditionedSpace']) {
      expect(elementFullConstructionR({ type, pitch: 90, extra_json: { vulcan_assembly_v1: envelope } } as never)).toBeCloseTo(0.6);
    }
    expect(elementFullConstructionR({ type: 'BuildingElementOpaque', pitch: 90, extra_json: { vulcan_assembly_v1: envelope } } as never)).toBeCloseTo(0.6);
  });

  it('doubles a stored half R, and keeps a stored full one', () => {
    const party = (extra: Record<string, unknown>) => ({ type: 'BuildingElementPartyWall', pitch: 90, extra_json: extra }) as never;
    expect(elementFullConstructionR(party({ thermal_resistance_construction: 0.3, construction_basis: 'half' }))).toBeCloseTo(0.6);
    expect(elementFullConstructionR(party({ thermal_resistance_construction: 0.6, construction_basis: 'full' }))).toBeCloseTo(0.6);
  });
});

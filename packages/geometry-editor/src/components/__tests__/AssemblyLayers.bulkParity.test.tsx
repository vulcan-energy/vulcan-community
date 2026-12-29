// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import React from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { GeometryWorkspaceResourcePort } from '../../../../geometry-editor-host/src/index';
import type { BundledAssemblyLibrary } from '../../lib/assemblyLibrary';
import type { AssemblyElementMode, AssemblyExample, MaterialRow } from '../../lib/assemblyTypes';

const assemblyLibraryMocks = vi.hoisted(() => ({ load: vi.fn(), upsert: vi.fn() }));

vi.mock('../../lib/assemblyLibrary', () => ({
  loadBundledAssemblyLibrary: assemblyLibraryMocks.load,
  upsertUserAssembly: assemblyLibraryMocks.upsert,
}));

import { AssemblyLayers } from '../AssemblyLayers';
import { computePatchFromSavedAssembly } from '../../lib/multiSelectAssemblyApply';
import { registerFakeAssemblyFabric } from '../../lib/__tests__/fakeAssemblyFabric';

registerFakeAssemblyFabric();

const workspacePort = {
  availability: 'available',
  readText: vi.fn(),
  readFile: vi.fn(),
  writeText: vi.fn(),
  writeBytes: vi.fn(),
  removeFile: vi.fn(),
  ensureDirectory: vi.fn(),
  exists: vi.fn(),
  list: vi.fn(),
} satisfies GeometryWorkspaceResourcePort;

// A cavity flagged as Annex F level 2: both paths store the same inputs with the layers.
const assembly: AssemblyExample = {
  id: 'user:asm:air-void-wall',
  name: 'Air-void wall',
  elementType: 'wall',
  sourceType: 'user',
  layers: [
    { kind: 'solid', materialId: 'insulation', thickness_m: 0.0999 },
    {
      kind: 'cavity',
      ventilation: 'unventilated',
      gap_thickness_m: 0.05,
      surface_emissivity: 'low',
      annexFAirVoidLevelOverride: 2,
    },
    { kind: 'solid', materialId: 'board', thickness_m: 0.01 },
  ],
};

const library = {
  materialsById: new Map([
    ['insulation', { id: 'insulation', name: 'Insulation', shortName: 'Insulation', lambda_W_mK: 0.04, density_kg_m3: 30, specific_heat_J_kg_K: 1400 } as unknown as MaterialRow],
    ['board', { id: 'board', name: 'Board', shortName: 'Board', lambda_W_mK: 1.0, density_kg_m3: 1000, specific_heat_J_kg_K: 1000 } as unknown as MaterialRow],
  ]),
  cavityResistanceByType: new Map(),
  cavityRows: [],
  examples: [assembly],
  materialCategories: [],
} as BundledAssemblyLibrary;

describe('saved assembly: inline layers versus bulk apply', () => {
  it.each<[AssemblyElementMode]>([['BuildingElementOpaque'], ['BuildingElementPartyWall']])(
    'writes the same build-up for %s, and no U-value or resistance (the layers give them)',
    async (elementMode) => {
      assemblyLibraryMocks.load.mockResolvedValue(library);
      const onApply = vi.fn();
      render(
        <AssemblyLayers
          elementMode={elementMode}
          elementPitchDeg={90}
          opaqueSubtype="wall"
          onApply={onApply}
          onAddMaterial={vi.fn()}
          workspaceResourcePort={workspacePort}
        />,
      );
      fireEvent.click(await screen.findByRole('button', { name: 'Search assemblies…' }));
      fireEvent.click(screen.getByText('Air-void wall'));
        const modalPatch = onApply.mock.calls[0]![0] as Record<string, unknown>;
      expect(modalPatch).toHaveProperty('u_value', undefined);
      expect(modalPatch).toHaveProperty('thermal_resistance_construction', undefined);
      // Applied layers replace every typed U input: a party wall's whole-wall and interpreted U,
      // and an existing wall's edited age band rows (as the multi-select apply does).
      if (elementMode === 'BuildingElementPartyWall') {
        expect(modalPatch).toHaveProperty('u_value_whole_wall', undefined);
        expect(modalPatch).toHaveProperty('u_value_interpreted_value', undefined);
      }
      expect(modalPatch).toHaveProperty('wall_layers', undefined);

      const bulk = computePatchFromSavedAssembly(assembly, library, elementMode, 90);
      expect(bulk.errors).toEqual([]);
      expect((bulk.patch.vulcan_assembly_v1 as { annexF_v1?: unknown }).annexF_v1).toMatchObject({ airVoidLevel: 2, airVoidLayerIndex: 1 });
      expect((bulk.patch.vulcan_assembly_v1 as { annexF_v1?: unknown }).annexF_v1).toEqual(
        (modalPatch.vulcan_assembly_v1 as { annexF_v1?: unknown }).annexF_v1,
      );
    },
  );
});

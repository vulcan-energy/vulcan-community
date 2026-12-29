// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import React from 'react';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { GeometryWorkspaceResourcePort } from '../../../../geometry-editor-host/src/index';
import type {
  ExternalConstructionDetailProfile,
  ExternalDetailCataloguePort,
} from '../../geometry/thermalBridge/externalDetailContracts';

const assemblyLibraryMocks = vi.hoisted(() => ({
  load: vi.fn(),
  upsert: vi.fn(),
}));

vi.mock('../../lib/assemblyLibrary', () => ({
  loadBundledAssemblyLibrary: assemblyLibraryMocks.load,
  upsertUserAssembly: assemblyLibraryMocks.upsert,
}));

import { AssemblyLayers } from '../AssemblyLayers';
import { arealHeatCapacityBandFromJPerM2K } from '../../lib/assemblyCalculator';
import type { AssemblyExample, RepeatingBridgeDefinition } from '../../lib/assemblyTypes';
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

const profile: ExternalConstructionDetailProfile = {
  id: 'manufacturer:wall:one',
  source: 'manufacturer',
  sourceName: 'Manufacturer details',
  sourceShortName: 'Maker',
  sourceUrl: 'https://example.test/details',
  importedAt: '2026-01-01T00:00:00.000Z',
  category: 'manufacturer',
  elementType: 'wall',
  systemName: 'Cavity wall',
  label: 'Maker cavity wall',
  optionLabel: 'Cavity wall option',
  junctions: [],
};

const externalDetailCataloguePort = {
  listProfiles: vi.fn(() => [profile]),
  getProfile: vi.fn((linkOrId) => {
    const id = typeof linkOrId === 'string' ? linkOrId : linkOrId?.profileId;
    return id === profile.id ? profile : undefined;
  }),
  getDetailsForJunction: vi.fn(() => []),
} satisfies ExternalDetailCataloguePort;

function renderModal(extraProps: Record<string, unknown> = {}) {
  return render(
    <AssemblyLayers
      elementMode="BuildingElementOpaque"
      elementPitchDeg={90}
      opaqueSubtype="wall"
      onApply={vi.fn()}
      onAddMaterial={vi.fn()}
      workspaceResourcePort={workspacePort}
      {...extraProps}
    />,
  );
}

describe('AssemblyLayers resource ports', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    assemblyLibraryMocks.load.mockResolvedValue({
      materialsById: new Map(),
      cavityResistanceByType: new Map(),
      cavityRows: [],
      examples: [],
      materialCategories: [],
    });
    assemblyLibraryMocks.upsert.mockResolvedValue(undefined);
  });

  it('has no direct private catalogue or file-service dependency', () => {
    const source = readFileSync(
      resolve(import.meta.dirname, '../AssemblyLayers.tsx'),
      'utf8',
    );
    expect(source).not.toContain("from '../lib/externalDetailLibraries'");
    expect(source).not.toContain("from '../lib/fileService'");
  });

  it('loads the current calculator through the supplied workspace resource port', async () => {
    renderModal();

    await waitFor(() => expect(assemblyLibraryMocks.load).toHaveBeenCalledWith(workspacePort));
    expect(screen.queryByText('Detail profile')).not.toBeInTheDocument();
  });

  it.each<RepeatingBridgeDefinition>([
    { mode: 'framing_fraction', framingFraction: 0.2 },
    { mode: 'spacing_width', spacing_m: 0.5, width_m: 0.1 },
  ])('retains saved repeating bridges when loading and applying $mode', async (definition) => {
    const bridges = [{ id: 'studs', bridgeMaterialId: 'timber', definition }];
    const assembly: AssemblyExample = {
      id: 'user:asm:bridged-wall', name: 'Saved framed wall', elementType: 'wall', sourceType: 'user',
      layers: [{ kind: 'solid', materialId: 'insulation', thickness_m: 0.2, repeatingBridges: bridges }],
    };
    assemblyLibraryMocks.load.mockResolvedValue({
      materialsById: new Map([
        ['insulation', { id: 'insulation', name: 'Insulation', shortName: 'Insulation', lambda_W_mK: 0.04, density_kg_m3: 30, specific_heat_J_kg_K: 1400 }],
        ['timber', { id: 'timber', name: 'Timber', shortName: 'Timber', lambda_W_mK: 0.13, density_kg_m3: 500, specific_heat_J_kg_K: 1500 }],
      ]),
      cavityResistanceByType: new Map(), cavityRows: [], examples: [assembly], materialCategories: [],
    });
    const onApply = vi.fn();
    renderModal({ onApply });

    fireEvent.click(await screen.findByRole('button', { name: 'Search assemblies…' }));
    fireEvent.click(screen.getByText('Saved framed wall'));

    expect(onApply).toHaveBeenCalledWith(expect.objectContaining({
      areal_heat_capacity: arealHeatCapacityBandFromJPerM2K(36720, 'surface'),
      vulcan_assembly_v1: expect.objectContaining({
        // Each layer and bridge stores its material's properties, so the model carries them.
        assemblySnapshot: expect.objectContaining({
          layers: [{
            kind: 'solid', materialId: 'insulation', thickness_m: 0.2, lambda_W_mK: 0.04, density_kg_m3: 30, specific_heat_J_kg_K: 1400,
            repeatingBridges: [{ ...bridges[0], lambda_W_mK: 0.13, density_kg_m3: 500, specific_heat_J_kg_K: 1500 }],
          }],
        }),
        arealHeatCapacity_J_m2K: expect.any(Number),
      }),
    }));
  });

  it('shows private detail suggestions only when a catalogue contribution is supplied', async () => {
    // The detail profile sits in the element's More.
    const more = document.body.appendChild(document.createElement('div'));
    renderModal({ externalDetailCataloguePort, moreSlot: more });

    await waitFor(() => expect(externalDetailCataloguePort.listProfiles).toHaveBeenCalled());
    expect(within(more).getByText('Detail profile')).toBeInTheDocument();
    fireEvent.click(within(more).getByRole('button', { name: 'Detail profile' }));
    fireEvent.click(screen.getByText('Maker · Cavity wall'));
    expect(screen.getByText('Cavity wall option')).toBeInTheDocument();
  });
});

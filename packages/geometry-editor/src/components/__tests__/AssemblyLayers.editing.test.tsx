// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import React from 'react';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi, type Mock } from 'vitest';
import type { GeometryWorkspaceResourcePort } from '../../../../geometry-editor-host/src/index';
import type { BundledAssemblyLibrary } from '../../lib/assemblyLibrary';
import type { AssemblyExample, MaterialRow } from '../../lib/assemblyTypes';

const assemblyLibraryMocks = vi.hoisted(() => ({ load: vi.fn(), upsert: vi.fn(), upsertMaterial: vi.fn() }));

vi.mock('../../lib/assemblyLibrary', () => ({
  loadBundledAssemblyLibrary: assemblyLibraryMocks.load,
  upsertUserAssembly: assemblyLibraryMocks.upsert,
  upsertUserMaterial: assemblyLibraryMocks.upsertMaterial,
}));

import { AssemblyLayers } from '../AssemblyLayers';
import { computePatchFromSavedAssembly, NO_ASSEMBLY_FABRIC_CALCULATOR } from '../../lib/multiSelectAssemblyApply';
import { setAssemblyFabricCalculator } from '../../lib/assemblyFabric';
import { fakeAssemblyFabric, registerFakeAssemblyFabric } from '../../lib/__tests__/fakeAssemblyFabric';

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

const material = (id: string, name: string, lambda: number): MaterialRow =>
  ({ id, name, shortName: name, lambda_W_mK: lambda, density_kg_m3: 500, specific_heat_J_kg_K: 1500 }) as unknown as MaterialRow;

const SOFTWOOD = 'mat.br443.timber_softwood';
const wall: AssemblyExample = {
  id: 'user:asm:wall', name: 'Insulated wall', elementType: 'wall', sourceType: 'user',
  layers: [{ kind: 'solid', materialId: 'insulation', thickness_m: 0.2 }],
};
const roof: AssemblyExample = {
  id: 'user:asm:roof', name: 'Insulated roof', elementType: 'roof', sourceType: 'user',
  layers: [{ kind: 'solid', materialId: 'insulation', thickness_m: 0.3 }],
};
const ventedRoof: AssemblyExample = {
  id: 'user:asm:vented-roof', name: 'Vented roof', elementType: 'roof', sourceType: 'user',
  layers: [
    { kind: 'solid', materialId: 'insulation', thickness_m: 0.2 },
    { kind: 'cavity', ventilation: 'well_ventilated', gap_thickness_m: 0.05, surface_emissivity: 'high' },
    { kind: 'solid', materialId: 'glass', thickness_m: 0.01 },
  ],
};
const thinWall: AssemblyExample = {
  id: 'user:asm:thin-wall', name: 'Thin wall', elementType: 'wall', sourceType: 'user',
  layers: [{ kind: 'solid', materialId: 'insulation', thickness_m: 0.1 }],
};
const sampleWall: AssemblyExample = {
  id: 'example.wall', name: 'Sample wall', elementType: 'wall',
  layers: [{ kind: 'solid', materialId: 'insulation', thickness_m: 0.15 }],
};
const threeLayerWall: AssemblyExample = {
  id: 'user:asm:three-layer', name: 'Three layer wall', elementType: 'wall', sourceType: 'user',
  layers: [
    { kind: 'solid', materialId: 'insulation', thickness_m: 0.1 },
    { kind: 'solid', materialId: SOFTWOOD, thickness_m: 0.05 },
    { kind: 'solid', materialId: 'insulation', thickness_m: 0.05 },
  ],
};
const twoCavityWall: AssemblyExample = {
  id: 'user:asm:two-cavity', name: 'Two cavity wall', elementType: 'wall', sourceType: 'user',
  layers: [
    { kind: 'solid', materialId: 'insulation', thickness_m: 0.1 },
    { kind: 'cavity', ventilation: 'unventilated', gap_thickness_m: 0.05, surface_emissivity: 'high' },
    { kind: 'solid', materialId: 'insulation', thickness_m: 0.1 },
    { kind: 'cavity', ventilation: 'unventilated', gap_thickness_m: 0.05, surface_emissivity: 'high' },
    { kind: 'solid', materialId: SOFTWOOD, thickness_m: 0.02 },
  ],
};
const cladWall: AssemblyExample = {
  id: 'user:asm:clad', name: 'Brick-clad frame', elementType: 'wall', sourceType: 'user',
  layers: [
    { kind: 'solid', materialId: 'insulation', thickness_m: 0.14 },
    { kind: 'cavity', ventilation: 'unventilated', gap_thickness_m: 0.05, surface_emissivity: 'high' },
    { kind: 'solid', materialId: 'brick', thickness_m: 0.1 },
  ],
};
const groundFloor: AssemblyExample = {
  id: 'user:asm:floor', name: 'Insulated floor', elementType: 'ground_floor', sourceType: 'user',
  layers: [{ kind: 'solid', materialId: 'insulation', thickness_m: 0.15 }],
};
const suspendedFloor: AssemblyExample = {
  id: 'user:asm:suspended', name: 'Suspended floor', elementType: 'ground_floor', sourceType: 'user',
  layers: [
    { kind: 'solid', materialId: 'insulation', thickness_m: 0.15 },
    { kind: 'cavity', ventilation: 'well_ventilated', gap_thickness_m: 0.4, surface_emissivity: 'high' },
    { kind: 'solid', materialId: SOFTWOOD, thickness_m: 0.02 },
  ],
};
const library = {
  materialsById: new Map([
    // Sorts first by name: a new bridge must not take it.
    ['glass', material('glass', '4mm Clear Float Cladding', 1)],
    ['insulation', material('insulation', 'Insulation', 0.04)],
    [SOFTWOOD, material(SOFTWOOD, 'Softwood', 0.13)],
    ['brick', material('brick', 'Brick', 0.77)],
  ]),
  cavityResistanceByType: new Map(),
  cavityRows: [],
  examples: [sampleWall, wall, thinWall, cladWall, roof, ventedRoof, groundFloor, suspendedFloor],
  materialCategories: [],
} as BundledAssemblyLibrary;

const layersOf = (props: Partial<React.ComponentProps<typeof AssemblyLayers>>) => (
  <AssemblyLayers
    elementMode="BuildingElementOpaque"
    elementPitchDeg={90}
    opaqueSubtype="wall"
    onApply={() => {}}
    workspaceResourcePort={workspacePort}
    onAddMaterial={() => {}}
    {...props}
  />
);

function renderLayers(props: Partial<React.ComponentProps<typeof AssemblyLayers>> = {}) {
  const onApply = vi.fn();
  render(layersOf({ onApply, ...props }));
  return onApply;
}

/** The element's More, open: where the corrections render. */
function moreSlot(): HTMLElement {
  const slot = document.createElement('div');
  document.body.appendChild(slot);
  return slot;
}

/** The layers the last edit applied. */
const layersApplied = (onApply: Mock) =>
  onApply.mock.calls.at(-1)![0].vulcan_assembly_v1.assemblySnapshot.layers;

function chooseMaterial(row: number, name: string) {
  fireEvent.click(screen.getByRole('button', { name: `Layer ${row} material` }));
  fireEvent.change(screen.getByLabelText('Search name or λ'), { target: { value: name } });
  fireEvent.click(screen.getByRole('option', { name: new RegExp(name) }));
}

/** Opens the open row's rafters or studs, which wait behind a quiet link. */
const openBridges = () => fireEvent.click(screen.getByRole('button', { name: '+ Rafters or studs' }));

async function pick(name: string) {
  fireEvent.click(await screen.findByRole('button', { name: 'Search assemblies…' }));
  fireEvent.click(screen.getByText(name));
}

describe('AssemblyLayers editing', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    assemblyLibraryMocks.load.mockResolvedValue(library);
    assemblyLibraryMocks.upsert.mockResolvedValue(undefined);
  });

  it('a roof opens as a roof: no Wall/Roof toggle, the roof library, and the save footer files it as a roof', async () => {
    renderLayers({ elementPitchDeg: 35, opaqueSubtype: 'roof' });
    fireEvent.click(await screen.findByRole('button', { name: 'Search assemblies…' }));
    expect(screen.queryByText('Fabric type')).not.toBeInTheDocument();
    expect(screen.queryByText('Insulated wall')).not.toBeInTheDocument();
    fireEvent.click(screen.getByText('Insulated roof'));
    fireEvent.click(screen.getByRole('button', { name: 'Insulated roof' }));
    fireEvent.click(screen.getByRole('button', { name: 'Save these layers as a build-up' }));
    await waitFor(() => expect(assemblyLibraryMocks.upsert).toHaveBeenCalled());
    expect(assemblyLibraryMocks.upsert.mock.calls[0]![0]).toMatchObject({ elementType: 'roof' });
  });

  it('an open row puts its material picker in place of its name, so the name shows once', async () => {
    renderLayers();
    await pick('Insulated wall');
    fireEvent.click(screen.getByRole('button', { name: 'Insulation' }));
    const row = document.querySelector('[data-layer-row="Layer 1"]') as HTMLElement;
    expect(within(row).queryByRole('button', { name: 'Insulation' })).not.toBeInTheDocument();
    expect(within(row).getByRole('button', { name: 'Layer 1 material' })).toHaveTextContent('Insulation');
    expect(row.textContent!.split('Insulation')).toHaveLength(2);
    expect(within(row).queryByText('Material')).not.toBeInTheDocument();
    fireEvent.click(within(row).getByRole('button', { name: 'Close Layer 1' }));
    expect(screen.getByRole('button', { name: 'Insulation' })).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByRole('button', { name: 'Layer 1 material' })).not.toBeInTheDocument();
  });

  it('open layers take the values of a library that the model reloads', async () => {
    const onApply = vi.fn();
    const { rerender } = render(layersOf({ onApply, modelLibrary: library }));
    await screen.findByRole('button', { name: 'Search assemblies…' });
    const updated = { ...library, materialsById: new Map(library.materialsById).set('insulation', material('insulation', 'Insulation', 0.03)) };
    rerender(layersOf({ onApply, modelLibrary: updated }));
    await pick('Insulated wall');
    expect(layersApplied(onApply)[0]).toMatchObject({ lambda_W_mK: 0.03 });
  });

  it('an open row shows its conductivity', async () => {
    renderLayers();
    await pick('Insulated wall');
    fireEvent.click(screen.getByRole('button', { name: 'Insulation' }));
    expect(await screen.findByText('λ 0.04 W/m·K')).toBeInTheDocument();
    expect(document.querySelector('[data-layer-row="Layer 1"] [data-layer-r]')).toHaveAttribute('title', 'R (m²·K/W)');
  });

  describe('a material of the assessor\'s own, from the one in the layer', () => {
    /** Edit beside the material of the layer, these values, and Add. */
    const addFrom = async (values: Record<string, string>) => {
      const onAddMaterial = vi.fn();
      const onApply = renderLayers({ onAddMaterial });
      await pick('Insulated wall');
      fireEvent.click(screen.getByRole('button', { name: 'Insulation' }));
      fireEvent.click(screen.getByRole('button', { name: 'Edit Insulation' }));
      for (const [label, value] of Object.entries(values)) fireEvent.change(screen.getByLabelText(new RegExp(`^${label}`)), { target: { value } });
      onApply.mockClear();
      fireEvent.click(screen.getByRole('button', { name: 'Add material' }));
      return { onApply, onAddMaterial };
    };

    it('has its density and specific heat, and goes into this layer and the materials of the assessor', async () => {
      const { onApply, onAddMaterial } = await addFrom({ 'Material name': 'Wood fibre', 'Thermal conductivity': '0.045' });
      expect(layersApplied(onApply)).toEqual([{
        kind: 'solid', materialId: expect.stringMatching(/^user:mat:/), thickness_m: 0.2,
        material_name: 'Wood fibre', material_insulation: 'Other', lambda_W_mK: 0.045, density_kg_m3: 500, specific_heat_J_kg_K: 1500,
      }]);
      expect(onAddMaterial).toHaveBeenCalledWith(expect.objectContaining({ id: layersApplied(onApply)[0].materialId, name: 'Wood fibre' }));
      expect(document.querySelector('[data-layer-conductivity]')).toHaveTextContent('λ 0.045 W/m·K');
      expect(document.querySelector('[data-layer-conductivity]')).not.toHaveTextContent('R =');
      expect(screen.queryByText('Density or specific heat missing: click Edit.')).not.toBeInTheDocument();
    });

    it('is no insulation with a λ that is not that of one', async () => {
      const { onApply } = await addFrom({ 'Thermal conductivity': '0.5' });
      expect(layersApplied(onApply)[0]).not.toHaveProperty('material_insulation');
    });

    it.each(['Density', 'Specific heat capacity'])('with no %s gives no heat capacity, and the layer says where to enter it', async (label) => {
      const { onApply } = await addFrom({ [label]: '' });
      expect(onApply.mock.calls.at(-1)![0].areal_heat_capacity).toBeUndefined();
      expect(screen.getByText('Density or specific heat missing: click Edit.')).toBeInTheDocument();
    });

    it('opens again with its name in a workspace whose library lacks it, and a library material takes its place', async () => {
      const { onApply: saved } = await addFrom({ 'Material name': 'Wood fibre', 'Thermal conductivity': '0.045' });
      cleanup();
      const onApply = renderLayers({ appliedEnvelope: saved.mock.calls.at(-1)![0].vulcan_assembly_v1 });
      fireEvent.click(await screen.findByRole('button', { name: 'Wood fibre' }));
      expect(document.querySelector('[data-layer-conductivity]')).toHaveTextContent('λ 0.045 W/m·K');
      chooseMaterial(1, 'Softwood');
      expect(layersApplied(onApply)).toEqual([{ kind: 'solid', materialId: SOFTWOOD, thickness_m: 0.2, lambda_W_mK: 0.13, density_kg_m3: 500, specific_heat_J_kg_K: 1500 }]);
    });

    it('goes into the library with a saved build-up, which names it by id', async () => {
      await addFrom({ 'Thermal conductivity': '0.045' });
      fireEvent.click(screen.getByRole('button', { name: 'Search assemblies…' }));
      fireEvent.click(screen.getByRole('button', { name: 'Save these layers as a build-up' }));
      await waitFor(() => expect(assemblyLibraryMocks.upsert).toHaveBeenCalled());
      const { id } = assemblyLibraryMocks.upsertMaterial.mock.calls[0]![0];
      expect(assemblyLibraryMocks.upsertMaterial.mock.calls[0]![0]).toMatchObject({ name: 'Insulation', lambda_W_mK: 0.045 });
      expect(assemblyLibraryMocks.upsert.mock.calls[0]![0].layers[0].materialId).toBe(id);
    });
  });

  describe('a material that is not in the list', () => {
    it('comes after the materials of the assessor, those of the model and the air gaps in the list', async () => {
      const own = { ...material('user:mat:1', 'Hemp board', 0.05) };
      renderLayers({ modelLibrary: { ...library, materialsById: new Map(library.materialsById).set(own.id, own), inModel: new Set(['brick']) } });
      await pick('Insulated wall');
      fireEvent.click(screen.getByRole('button', { name: 'Insulation' }));
      fireEvent.click(screen.getByRole('button', { name: 'Layer 1 material' }));
      expect(within(screen.getByRole('listbox')).getAllByRole('group').map((group) => group.getAttribute('aria-label'))).toEqual(['Yours', 'In this model', 'Air gaps', 'Other materials']);
      expect(within(screen.getByRole('listbox')).getAllByRole('option').map((option) => option.textContent)).toEqual([expect.stringMatching(/^Hemp board/), expect.stringMatching(/^Brick/), expect.stringMatching(/^Insulation/)]);
    });

    const add = async (typed: string) => {
      const onAddMaterial = vi.fn();
      const onApply = renderLayers({ onAddMaterial });
      await pick('Insulated wall');
      fireEvent.click(screen.getByRole('button', { name: 'Insulation' }));
      fireEvent.click(screen.getByRole('button', { name: 'Layer 1 material' }));
      fireEvent.change(screen.getByLabelText('Search name or λ'), { target: { value: typed } });
      fireEvent.click(screen.getByRole('button', { name: `Add "${typed}"` }));
      onApply.mockClear();
      return { onApply, onAddMaterial, press: () => fireEvent.click(screen.getByRole('button', { name: 'Add material' })) };
    };

    it('is added from the list: the layer takes its values, and what is needed is asked, not filled in', async () => {
      const { onApply, onAddMaterial, press } = await add('Hemp board');
      expect(screen.getByLabelText('Material name')).toHaveValue('Hemp board');
      expect(screen.getByLabelText(/^Thermal conductivity/)).toHaveValue('');
      press();
      expect(screen.getByText('Enter a thermal conductivity above 0, up to 500 W/m·K, with a point for decimals.')).toBeInTheDocument();
      expect(screen.queryByLabelText('Type of insulation')).not.toBeInTheDocument();
      fireEvent.change(screen.getByLabelText(/^Thermal conductivity/), { target: { value: '0.041' } });
      press();
      expect(onAddMaterial).not.toHaveBeenCalled();
      expect(screen.getByText('Choose the type of insulation.')).toBeInTheDocument();
      fireEvent.change(screen.getByLabelText('Type of insulation'), { target: { value: 'Mineral wool' } });
      press();
      const [[material]] = onAddMaterial.mock.calls as [[MaterialRow]];
      expect(material).toMatchObject({ name: 'Hemp board', lambda_W_mK: 0.041 });
      // No density was typed: it is not known, and not that of the layer before.
      expect(layersApplied(onApply)).toEqual([{ kind: 'solid', materialId: material.id, thickness_m: 0.2, material_name: 'Hemp board', material_insulation: 'Mineral wool', lambda_W_mK: 0.041 }]);
      expect(screen.queryByRole('form', { name: 'Add a material' })).not.toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Layer 1 material' })).toHaveFocus();
    });

    it('is added again with other values under a name that the list has', async () => {
      const { onApply, press } = await add('Softwood');
      fireEvent.change(screen.getByLabelText(/^Thermal conductivity/), { target: { value: '0.14' } });
      press();
      expect(layersApplied(onApply)).toMatchObject([{ material_name: 'Softwood', lambda_W_mK: 0.14 }]);
    });
  });

  it('a thickness of 12.5 mm stays 12.5 mm on screen', async () => {
    const onApply = renderLayers();
    await pick('Insulated wall');
    fireEvent.click(screen.getByRole('button', { name: 'Insulation' }));
    const field = screen.getByLabelText('Layer 1 thickness (mm)');
    const user = userEvent.setup();
    await user.clear(field);
    await user.type(field, '12.5');
    await user.tab();
    expect(field).toHaveDisplayValue('12.5');
    expect(layersApplied(onApply)[0].thickness_m).toBe(0.0125);
  });

  it('a "+ Rafters or studs" opened on a removed row does not carry to the row that takes its place', async () => {
    renderLayers({ appliedEnvelope: computePatchFromSavedAssembly(threeLayerWall, library, 'BuildingElementOpaque', 90).patch.vulcan_assembly_v1 as never });
    fireEvent.click((await screen.findAllByRole('button', { name: 'Insulation' }))[0]!);
    openBridges();
    fireEvent.click(screen.getByRole('button', { name: 'Remove layer' }));
    fireEvent.click(screen.getByRole('button', { name: 'Softwood' }));
    expect(screen.getByRole('button', { name: '+ Rafters or studs' })).toBeInTheDocument();
  });

  it('rafters or studs wait behind a quiet link, and open by themselves on a layer that has them', async () => {
    const onApply = renderLayers();
    await pick('Insulated wall');
    fireEvent.click(screen.getByRole('button', { name: 'Insulation' }));
    expect(screen.queryByText('Rafters or studs')).not.toBeInTheDocument();
    expect(screen.queryByLabelText('Layer 1 framing fraction')).not.toBeInTheDocument();
    openBridges();
    const row = document.querySelector('[data-layer-row="Layer 1"]') as HTMLElement;
    const text = row.textContent ?? '';
    expect(text.indexOf('Rafters or studs')).toBeLessThan(text.indexOf('Remove layer'));
    expect(screen.getByRole('button', { name: 'Layer 1 rafters or studs material' })).toHaveTextContent('Softwood');
    fireEvent.change(screen.getByLabelText('Layer 1 framing fraction'), { target: { value: '0.12' } });
    expect(layersApplied(onApply)[0].repeatingBridges).toEqual([
      expect.objectContaining({ id: expect.any(String), bridgeMaterialId: SOFTWOOD, definition: { mode: 'framing_fraction', framingFraction: 0.12 } }),
    ]);
    fireEvent.click(screen.getByRole('button', { name: 'Close Layer 1' }));
    fireEvent.click(screen.getByRole('button', { name: 'Insulation' }));
    expect(screen.queryByRole('button', { name: '+ Rafters or studs' })).not.toBeInTheDocument();
    fireEvent.focus(screen.getByLabelText('Layer 1 framing fraction'));
    fireEvent.change(screen.getByLabelText('Layer 1 framing fraction'), { target: { value: '' } });
    fireEvent.blur(screen.getByLabelText('Layer 1 framing fraction'));
    expect(layersApplied(onApply)[0].repeatingBridges).toBeUndefined();
  });

  it('a fraction typed key by key keeps its field and focus, and saves what was typed', async () => {
    const onApply = renderLayers();
    await pick('Insulated wall');
    fireEvent.click(screen.getByRole('button', { name: 'Insulation' }));
    openBridges();
    const user = userEvent.setup();
    await user.click(screen.getByLabelText('Layer 1 framing fraction'));
    await user.keyboard('0.12');
    expect(document.activeElement).toBe(screen.getByLabelText('Layer 1 framing fraction'));
    expect(layersApplied(onApply)[0].repeatingBridges[0].definition).toEqual({ mode: 'framing_fraction', framingFraction: 0.12 });
  });

  it('spacing then width typed key by key save both as typed', async () => {
    const onApply = renderLayers();
    await pick('Insulated wall');
    fireEvent.click(screen.getByRole('button', { name: 'Insulation' }));
    openBridges();
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: 'Spacing and width' }));
    await user.click(screen.getByLabelText('Layer 1 spacing (mm)'));
    await user.keyboard('600');
    await user.click(screen.getByLabelText('Layer 1 width (mm)'));
    await user.keyboard('38');
    expect(document.activeElement).toBe(screen.getByLabelText('Layer 1 width (mm)'));
    expect(layersApplied(onApply)[0].repeatingBridges[0].definition).toEqual({ mode: 'spacing_width', spacing_m: 0.6, width_m: 0.038 });
  });

  it('switching to spacing and width keeps the bridge until the new numbers are given', async () => {
    const onApply = renderLayers();
    await pick('Insulated wall');
    fireEvent.click(screen.getByRole('button', { name: 'Insulation' }));
    openBridges();
    const user = userEvent.setup();
    await user.click(screen.getByLabelText('Layer 1 framing fraction'));
    await user.keyboard('0.12');
    await user.click(screen.getByRole('button', { name: 'Spacing and width' }));
    expect(screen.getByLabelText('Layer 1 spacing (mm)')).toBeInTheDocument();
    expect(layersApplied(onApply)[0].repeatingBridges[0].definition).toEqual({ mode: 'framing_fraction', framingFraction: 0.12 });
    await user.click(screen.getByLabelText('Layer 1 spacing (mm)'));
    await user.keyboard('600');
    await user.click(screen.getByLabelText('Layer 1 width (mm)'));
    await user.keyboard('38');
    expect(layersApplied(onApply)[0].repeatingBridges).toEqual([
      expect.objectContaining({ id: expect.any(String), bridgeMaterialId: SOFTWOOD, definition: { mode: 'spacing_width', spacing_m: 0.6, width_m: 0.038 } }),
    ]);
  });

  it('backspacing through a fraction keeps the bridge while the field is being edited', async () => {
    const onApply = renderLayers();
    await pick('Insulated wall');
    fireEvent.click(screen.getByRole('button', { name: 'Insulation' }));
    openBridges();
    const user = userEvent.setup();
    const field = screen.getByLabelText('Layer 1 framing fraction');
    await user.click(field);
    await user.keyboard('0.12');
    await user.keyboard('{Backspace}{Backspace}{Backspace}');
    expect(layersApplied(onApply)[0].repeatingBridges).toHaveLength(1);
    await user.keyboard('.15');
    expect(layersApplied(onApply)[0].repeatingBridges[0].definition).toEqual({ mode: 'framing_fraction', framingFraction: 0.15 });
    const bridgesOf = (call: unknown[]) => (call[0] as { vulcan_assembly_v1: { assemblySnapshot: { layers: { repeatingBridges?: unknown[] }[] } } })
      .vulcan_assembly_v1.assemblySnapshot.layers[0]!.repeatingBridges;
    const created = onApply.mock.calls.findIndex((call) => bridgesOf(call));
    expect(onApply.mock.calls.slice(created).every((call) => bridgesOf(call))).toBe(true);
  });

  it('rafters or studs by spacing and width: the bridge comes once both are given', async () => {
    const onApply = renderLayers();
    await pick('Insulated wall');
    fireEvent.click(screen.getByRole('button', { name: 'Insulation' }));
    openBridges();
    fireEvent.click(screen.getByRole('button', { name: 'Spacing and width' }));
    fireEvent.change(screen.getByLabelText('Layer 1 spacing (mm)'), { target: { value: '600' } });
    expect(layersApplied(onApply)[0].repeatingBridges).toBeUndefined();
    fireEvent.change(screen.getByLabelText('Layer 1 width (mm)'), { target: { value: '38' } });
    expect(layersApplied(onApply)[0].repeatingBridges).toEqual([
      expect.objectContaining({ id: expect.any(String), bridgeMaterialId: SOFTWOOD, definition: { mode: 'spacing_width', spacing_m: 0.6, width_m: 0.038 } }),
    ]);
  });

  it('a cavity is a material: an air gap from the material list makes the row a cavity of its thickness, open to its emissivity and air-gap effect', async () => {
    const onApply = renderLayers({ appliedEnvelope: computePatchFromSavedAssembly(threeLayerWall, library, 'BuildingElementOpaque', 90).patch.vulcan_assembly_v1 as never });
    fireEvent.click(await screen.findByRole('button', { name: 'Softwood' }));
    expect(screen.queryByLabelText('Layer type')).not.toBeInTheDocument();
    chooseMaterial(2, 'Air gap, unventilated');
    expect(layersApplied(onApply)[1]).toEqual({ kind: 'cavity', ventilation: 'unventilated', gap_thickness_m: 0.05, surface_emissivity: 'high' });
    expect(screen.getByRole('button', { name: 'Layer 2 material' })).toHaveTextContent('Air gap, unventilated');
    expect(screen.getByLabelText('Cavity emissivity')).toBeInTheDocument();
    expect(screen.getByLabelText('Optional extra air-gap effect')).toBeInTheDocument();
    expect(screen.queryByText('Rafters or studs')).not.toBeInTheDocument();
    chooseMaterial(2, 'Air gap, well ventilated');
    expect(layersApplied(onApply)[1]).toEqual({ kind: 'cavity', ventilation: 'well_ventilated', gap_thickness_m: 0.05, surface_emissivity: 'high' });
  });

  it('a material chosen on an air-gap row makes it solid, at the gap\'s thickness', async () => {
    const onApply = renderLayers({ elementPitchDeg: 35, opaqueSubtype: 'roof' });
    await pick('Vented roof');
    fireEvent.click(screen.getByRole('button', { name: 'Air gap, well ventilated' }));
    chooseMaterial(2, 'Insulation');
    expect(layersApplied(onApply)[1]).toEqual(expect.objectContaining({ kind: 'solid', materialId: 'insulation', thickness_m: 0.05 }));
  });

  it('with two cavities, a cavity row\'s air-gap effect makes it the main cavity: no separate main-cavity field', async () => {
    const onApply = renderLayers({ appliedEnvelope: computePatchFromSavedAssembly(twoCavityWall, library, 'BuildingElementOpaque', 90).patch.vulcan_assembly_v1 as never });
    await screen.findAllByRole('button', { name: 'Air gap, unventilated' });
    expect(screen.queryByText('Main cavity for the optional air-gap extra')).not.toBeInTheDocument();
    fireEvent.click(screen.getAllByRole('button', { name: 'Air gap, unventilated' })[1]!);
    const effect = screen.getByLabelText('Optional extra air-gap effect');
    expect(effect).toHaveValue('none');
    fireEvent.change(effect, { target: { value: '2' } });
    const envelope = onApply.mock.calls.at(-1)![0].vulcan_assembly_v1;
    expect(envelope.assemblySnapshot.annexFPrimaryCavityLayerIndex).toBe(3);
    expect(envelope.assemblySnapshot.layers[3].annexFAirVoidLevelOverride).toBe(2);
    expect(envelope.annexF_v1).toMatchObject({ airVoidLevel: 2 });
  });

  it('each library option shows its U, and the picker keeps the chosen name', async () => {
    renderLayers();
    const u = computePatchFromSavedAssembly(wall, library, 'BuildingElementOpaque', 90).preview.u;
    fireEvent.click(await screen.findByRole('button', { name: 'Search assemblies…' }));
    expect(within(screen.getByRole('option', { name: /Insulated wall/ })).getByText(u.toFixed(2))).toBeInTheDocument();
    fireEvent.click(screen.getByText('Insulated wall'));
    expect(screen.getByRole('button', { name: 'Insulated wall' })).toBeInTheDocument();
  });

  it('each option wraps its full name (in its title) and carries its U in its accessible name; the list is labelled Layers', async () => {
    renderLayers();
    const u = computePatchFromSavedAssembly(wall, library, 'BuildingElementOpaque', 90).preview.u;
    fireEvent.click(await screen.findByRole('button', { name: 'Search assemblies…' }));
    expect(screen.getByRole('listbox', { name: 'Layers' })).toBeInTheDocument();
    const option = screen.getByRole('option', { name: `Insulated wall, U ${u.toFixed(2)}` });
    const label = within(option).getByText('Insulated wall');
    expect(label).toHaveAttribute('title', 'Insulated wall');
    expect(label).toHaveStyle({ fontWeight: '400', WebkitLineClamp: '2' });
  });

  it('clears "Saved to your build-ups" at the next layer edit', async () => {
    renderLayers();
    await pick('Insulated wall');
    fireEvent.click(screen.getByRole('button', { name: 'Insulated wall' }));
    fireEvent.click(screen.getByRole('button', { name: 'Save these layers as a build-up' }));
    expect(await screen.findByText('Saved to your build-ups')).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('Layer 1 thickness (mm)'), { target: { value: '120' } });
    expect(screen.queryByText('Saved to your build-ups')).not.toBeInTheDocument();
  });

  it('groups the picker as yours, then the library of this type, with a filter', async () => {
    renderLayers();
    fireEvent.click(await screen.findByRole('button', { name: 'Search assemblies…' }));
    const headings = within(screen.getByRole('listbox')).getAllByRole('group').map((group) => group.getAttribute('aria-label'));
    expect(headings).toEqual(['Yours', 'Library · Walls']);
    expect(screen.getByPlaceholderText('Filter')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Save to library' })).not.toBeInTheDocument();
  });

  it('the save footer saves the layers to the library, closes the menu and hands on the reloaded library', async () => {
    const onLibrarySaved = vi.fn();
    renderLayers({ onLibrarySaved });
    await pick('Insulated wall');
    expect(screen.queryByRole('button', { name: 'Save to library' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Insulated wall' }));
    fireEvent.click(screen.getByRole('button', { name: 'Save these layers as a build-up' }));
    await waitFor(() => expect(assemblyLibraryMocks.upsert).toHaveBeenCalledTimes(1));
    expect(assemblyLibraryMocks.upsert.mock.calls[0]![0]).toMatchObject({ elementType: 'wall', layers: wall.layers });
    expect(screen.queryByRole('listbox')).not.toBeInTheDocument();
    await waitFor(() => expect(onLibrarySaved).toHaveBeenCalledWith(library));
    expect(screen.getByText('Saved to your build-ups')).toBeInTheDocument();
  });

  it('a ground floor option shows the R_f it writes, not a U', async () => {
    renderLayers({ elementMode: 'BuildingElementGround', elementPitchDeg: 180, groundFloorType: 'Slab_no_edge_insulation' });
    const r = computePatchFromSavedAssembly(groundFloor, library, 'BuildingElementGround', 180, {
      groundFloorType: 'Slab_no_edge_insulation',
    }).preview.r;
    fireEvent.click(await screen.findByRole('button', { name: 'Search assemblies…' }));
    expect(within(screen.getByRole('option', { name: /Insulated floor/ })).getByText(`R_f ${r.toFixed(2)}`)).toBeInTheDocument();
  });

  it('picking a library row clears the fasteners set before, so the applied U is the option U', async () => {
    const onApply = renderLayers({ moreSlot: moreSlot() });
    await pick('Insulated wall');
    fireEvent.change(screen.getByLabelText('How many per square metre of face?'), { target: { value: '4' } });
    fireEvent.change(screen.getByLabelText(/Heat loss per fastener/), { target: { value: '0.05' } });
    fireEvent.click(screen.getByRole('button', { name: 'Insulated wall' }));
    fireEvent.click(screen.getByText('Thin wall'));
    expect(screen.getByLabelText('How many per square metre of face?')).toHaveValue('');
    expect(onApply.mock.calls.at(-1)![0].vulcan_assembly_v1.annexF_v1).toBeUndefined();
  });

  it('the corrections sit in the element\'s More: a blank number means none, with no include checkboxes', async () => {
    const more = moreSlot();
    const onApply = renderLayers({ elementPitchDeg: 35, opaqueSubtype: 'roof', moreSlot: more });
    await pick('Insulated roof');
    expect(screen.queryByText('Advanced corrections')).not.toBeInTheDocument();
    expect(screen.queryByRole('checkbox')).not.toBeInTheDocument();
    const nf = within(more).getByLabelText('How many per square metre of face?');
    fireEvent.change(nf, { target: { value: '4' } });
    fireEvent.change(within(more).getByLabelText(/Heat loss per fastener/), { target: { value: '0.05' } });
    expect(onApply.mock.calls.at(-1)![0].vulcan_assembly_v1.annexF_v1).toMatchObject({ fastenerNf_per_m2: 4, fastenerChi_W_per_m2K: 0.05, invertedRoof: false });
    fireEvent.change(nf, { target: { value: '' } });
    expect(onApply.mock.calls.at(-1)![0].vulcan_assembly_v1.annexF_v1?.fastenerNf_per_m2 ?? 0).toBe(0);
    const fx = within(more).getByLabelText(/Drainage \/ system factor/);
    expect(fx).toHaveValue('');
    fireEvent.change(fx, { target: { value: '0.04' } });
    expect(onApply.mock.calls.at(-1)![0].vulcan_assembly_v1.annexF_v1).toMatchObject({ invertedRoof: true, f_times_x: 0.04 });
    fireEvent.change(fx, { target: { value: '' } });
    expect(onApply.mock.calls.at(-1)![0].vulcan_assembly_v1.annexF_v1?.invertedRoof ?? false).toBe(false);
  });

  // A correction below zero is refused by the Rust assembly calculator (assembly_u_value.rs annex_input_errors and its tests).
  it('a blank rainfall uses the default', async () => {
    const more = moreSlot();
    const onApply = renderLayers({ elementPitchDeg: 35, opaqueSubtype: 'roof', moreSlot: more });
    await pick('Insulated roof');
    const rain = within(more).getByLabelText(/Heating-season rainfall/);
    expect(rain).toHaveValue('');
    expect(rain).toHaveAttribute('placeholder', '2.5 (UK default)');
    fireEvent.change(within(more).getByLabelText(/Drainage \/ system factor/), { target: { value: '0.04' } });
    fireEvent.change(rain, { target: { value: '3' } });
    expect(onApply.mock.calls.at(-1)![0].vulcan_assembly_v1.annexF_v1).toMatchObject({ p_mm_per_day: 3 });
    fireEvent.change(rain, { target: { value: '' } });
    expect(onApply.mock.calls.at(-1)![0].vulcan_assembly_v1.annexF_v1).toMatchObject({ p_mm_per_day: 2.5 });
  });

  it('refuses a blank layer thickness: nothing applies and the box says what to enter', async () => {
    const onApply = renderLayers();
    await pick('Insulated wall');
    const applied = onApply.mock.calls.length;
    const field = screen.getByLabelText('Layer 1 thickness (mm)');
    fireEvent.focus(field);
    fireEvent.change(field, { target: { value: '' } });
    expect(onApply).toHaveBeenCalledTimes(applied);
    expect(field).toHaveAttribute('aria-invalid', 'true');
    expect(field).toHaveAccessibleDescription('Enter a thickness in mm for Layer 1. A blank thickness is not used.');
  });

  it('with More closed the corrections are not shown', async () => {
    renderLayers({ moreSlot: null });
    await pick('Insulated wall');
    expect(screen.queryByLabelText('How many per square metre of face?')).not.toBeInTheDocument();
  });

  it('shows no error before any input, then one error line', async () => {
    const onApply = renderLayers();
    await screen.findByRole('button', { name: 'Search assemblies…' });
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Add a layer at the outside' }));
    expect(screen.getAllByRole('alert')).toHaveLength(1);
    expect(onApply).not.toHaveBeenCalled();
  });

  it('applies each edit as it is made, with no Update element or Writes to element', async () => {
    const onApply = renderLayers();
    await pick('Insulated wall');
    expect(onApply).toHaveBeenCalledTimes(1);
    // The layers give the U-value and resistance (derived, not stored): the patch clears stored ones.
    expect(onApply.mock.calls[0]![0]).toHaveProperty('u_value', undefined);
    expect(onApply.mock.calls[0]![0]).toHaveProperty('thermal_resistance_construction', undefined);
    expect(screen.queryByRole('button', { name: 'Update element' })).not.toBeInTheDocument();
    expect(screen.queryByText('Writes to element')).not.toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('Layer 1 thickness (mm)'), { target: { value: '100' } });
    expect(onApply).toHaveBeenCalledTimes(2);
    expect(onApply.mock.calls[1]![0].vulcan_assembly_v1.assemblySnapshot.layers[0].thickness_m).toBe(0.1);
  });

  it('in a host without the Rust calculator, picking layers applies nothing and says why', async () => {
    setAssemblyFabricCalculator(null);
    try {
      const onApply = renderLayers();
      await pick('Insulated wall');
      expect(onApply).not.toHaveBeenCalled();
      expect(screen.getByRole('alert')).toHaveTextContent(NO_ASSEMBLY_FABRIC_CALCULATOR);
    } finally {
      setAssemblyFabricCalculator(fakeAssemblyFabric);
    }
  });

  it('a saved build-up whose material is gone keeps the layer, asks for its material, and gives no value until it has one', async () => {
    const lost: AssemblyExample = { ...wall, id: 'user:asm:lost', name: 'Lost wall', layers: [
      { kind: 'solid', materialId: SOFTWOOD, thickness_m: 0.05 }, { kind: 'solid', materialId: 'user:mat:gone', thickness_m: 0.2 },
    ] };
    assemblyLibraryMocks.load.mockResolvedValue({ ...library, examples: [...library.examples, lost] });
    expect(computePatchFromSavedAssembly(lost, library, 'BuildingElementOpaque', 90)).toMatchObject({ patch: {}, errors: [expect.stringMatching(/^Layer 2: /)] });
    const onApply = renderLayers();
    await pick('Lost wall');
    const rows = () => [...document.querySelectorAll('[data-layer-row]')].map((row) => row.textContent);
    expect(rows()).toHaveLength(2);
    expect(rows()[1]).toContain('Choose a material');
    expect(screen.getByRole('alert')).toHaveTextContent('Layer 2: ');
    expect(onApply).not.toHaveBeenCalled();
  });

  it('rows run inside to outside: + layer at the inside puts the new layer first, and an open row removes', async () => {
    const onApply = renderLayers();
    await pick('Insulated wall');
    const rows = () => [...document.querySelectorAll('[data-layer-row]')].map((row) => row.textContent);
    fireEvent.click(screen.getByRole('button', { name: 'Add a layer at the inside' }));
    expect(rows()[0]).toContain('Choose a material');
    expect(rows()[1]).toContain('Insulation');
    fireEvent.click(screen.getByRole('button', { name: 'Remove layer' }));
    expect(rows()).toHaveLength(1);
    expect(screen.queryByRole('button', { name: 'Remove layer' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Insulation' }));
    expect(screen.getByRole('button', { name: 'Remove layer' })).toBeInTheDocument();
    expect(onApply.mock.calls.at(-1)![0].vulcan_assembly_v1.assemblySnapshot.layers).toEqual(wall.layers.map((layer) => expect.objectContaining(layer)));
  });

  it('a removed middle layer takes only its own row: the next row keeps its typed text', async () => {
    const applied = computePatchFromSavedAssembly(threeLayerWall, library, 'BuildingElementOpaque', 90).patch.vulcan_assembly_v1 as never;
    renderLayers({ appliedEnvelope: applied });
    expect(await screen.findByLabelText('Layer 3 thickness (mm)')).toHaveValue('50');
    // Text that is not a number stays in its field while it has focus, and is not applied.
    fireEvent.focus(screen.getByLabelText('Layer 3 thickness (mm)'));
    fireEvent.change(screen.getByLabelText('Layer 3 thickness (mm)'), { target: { value: 'x' } });
    fireEvent.click(screen.getByRole('button', { name: 'Softwood' }));
    fireEvent.click(screen.getByRole('button', { name: 'Remove layer' }));
    expect(screen.getByLabelText('Layer 1 thickness (mm)')).toHaveValue('100');
    expect(screen.getByLabelText('Layer 2 thickness (mm)')).toHaveValue('x');
  });

  it('typing a thickness keeps the field when each applied edit comes back as a new envelope, as the element editor sends it', async () => {
    const first = computePatchFromSavedAssembly(threeLayerWall, library, 'BuildingElementOpaque', 90).patch.vulcan_assembly_v1;
    // The element editor reads the envelope from the element again on each render: new objects each time.
    function Parent() {
      const [envelope, setEnvelope] = React.useState(first);
      return (
        <AssemblyLayers
          elementMode="BuildingElementOpaque"
          elementPitchDeg={90}
          opaqueSubtype="wall"
          appliedEnvelope={envelope as never}
          onApply={(patch) => setEnvelope(JSON.parse(JSON.stringify(patch!.vulcan_assembly_v1)))}
          onAddMaterial={vi.fn()}
          workspaceResourcePort={workspacePort}
        />
      );
    }
    render(<Parent />);
    const field = await screen.findByLabelText('Layer 1 thickness (mm)');
    const user = userEvent.setup();
    await user.clear(field);
    await user.type(field, '123');
    expect(screen.getByLabelText('Layer 1 thickness (mm)')).toBe(field);
    expect(field).toHaveFocus();
    expect(field).toHaveValue('123');
  });

  it('opens on the element\'s layers and applies nothing until they change', async () => {
    const applied = computePatchFromSavedAssembly(wall, library, 'BuildingElementOpaque', 90).patch.vulcan_assembly_v1 as never;
    const onApply = renderLayers({ appliedEnvelope: applied });
    expect(await screen.findByRole('button', { name: 'Insulation' })).toBeInTheDocument();
    expect(screen.getByLabelText('Layer 1 thickness (mm)')).toHaveValue('200');
    expect(onApply).not.toHaveBeenCalled();
  });

  /** The element editor, which gives back what was applied: an undo gives back what was there before. */
  function Editor({ example, seen, ...props }: { example: AssemblyExample; seen: Mock } & Partial<React.ComponentProps<typeof AssemblyLayers>>) {
    const [envelope, setEnvelope] = React.useState(() => computePatchFromSavedAssembly(example, library, 'BuildingElementOpaque', 90).patch.vulcan_assembly_v1);
    const [first] = React.useState(envelope);
    return (
      <>
        <button onClick={() => setEnvelope(first)}>Undo</button>
        {layersOf({ appliedEnvelope: envelope as never, onApply: (patch) => { seen(patch); setEnvelope(JSON.parse(JSON.stringify(patch!.vulcan_assembly_v1))); }, ...props })}
      </>
    );
  }
  const floorSelect = () => screen.getByLabelText('Floor rests on') as HTMLSelectElement;
  const floorIsOn = () => floorSelect().selectedOptions[0]?.textContent;

  it('asks which layer the floor rests on where more than one could, keeps the answer, and drops it when that layer is no more the same kind', async () => {
    const seen = vi.fn();
    render(<Editor example={cladWall} seen={seen} />);
    await screen.findByText('Floor rests on');
    expect(floorIsOn()).toBe('Not stated');
    const hint = 'Frame: the outermost layer between the studs';
    expect(screen.getByText(hint)).toBeInTheDocument();
    fireEvent.change(floorSelect(), { target: { value: '0' } });
    expect(screen.queryByText(hint)).not.toBeInTheDocument();
    expect(layersApplied(seen).map((l: object) => 'carriesFloor' in l)).toEqual([true, false, false]);
    expect(floorIsOn()).toBe('Insulation 140 mm');
    expect(screen.queryByText('the only layer that can')).not.toBeInTheDocument();
    // The picker still says which build-up it is.
    expect(screen.getByRole('button', { name: 'Brick-clad frame' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Undo' }));
    expect(floorIsOn()).toBe('Not stated');
    fireEvent.change(floorSelect(), { target: { value: '0' } });
    fireEvent.click(screen.getByRole('button', { name: 'Insulation' }));
    chooseMaterial(1, 'Softwood');
    expect(JSON.stringify(layersApplied(seen))).not.toContain('carriesFloor');
  });

  it('fills in the only layer that a floor can rest on, says so, and stores no choice', async () => {
    const seen = vi.fn();
    render(<Editor example={wall} seen={seen} />);
    expect(await screen.findByText('the only layer that can')).toBeInTheDocument();
    expect(floorIsOn()).toBe('Insulation 200 mm');
    expect(seen).not.toHaveBeenCalled();
  });

  it('says what the floor next door rests on, unless both floors rest on the one layer that can', async () => {
    const seen = vi.fn();
    const leaf = { kind: 'solid' as const, materialId: 'brick', thickness_m: 0.1 };
    const twoLeaves: AssemblyExample = { ...wall, id: 'user:asm:leaves', layers: [leaf, { ...leaf, materialId: 'insulation', thickness_m: 0.05 }, leaf] };
    const { rerender } = render(<Editor key="leaves" example={twoLeaves} seen={seen} elementMode="BuildingElementPartyWall" />);
    const nextDoor = () => screen.getByLabelText('Next door, floor rests on') as HTMLSelectElement;
    await screen.findByText('Next door, floor rests on');
    // The two leaves have one name.
    expect([floorIsOn(), nextDoor().selectedOptions[0]?.textContent]).toEqual(['Brick 100 mm, layer 1', 'Brick 100 mm, layer 3']);
    expect([...floorSelect().options].map((o) => o.textContent)).toContain('Insulation 50 mm');
    expect(screen.getAllByText('the only layer that can')).toHaveLength(2);
    fireEvent.change(nextDoor(), { target: { value: '0' } });
    expect(layersApplied(seen).map((l: object) => 'carriesFarFloor' in l)).toEqual([true, false, false]);
    rerender(<Editor key="one" example={wall} seen={vi.fn()} elementMode="BuildingElementPartyWall" />);
    expect(await screen.findByText('Floor rests on')).toBeInTheDocument();
    expect(screen.queryByText('Next door, floor rests on')).not.toBeInTheDocument();
  });

  it('a roof has no floor on it', async () => {
    renderLayers({ elementPitchDeg: 35, opaqueSubtype: 'roof' });
    await pick('Insulated roof');
    expect(screen.queryByText('Floor rests on')).not.toBeInTheDocument();
  });

  it('a roof over a well-ventilated cavity shows R on the rows inside it, and none on the cavity or the rows outside', async () => {
    renderLayers({ elementPitchDeg: 35, opaqueSubtype: 'roof' });
    await pick('Vented roof');
    const r = (n: number) => document.querySelector(`[data-layer-row="Layer ${n}"] [data-layer-r]`)?.textContent;
    await waitFor(() => expect(r(1)).toBe('5.00'));
    expect(r(2)).toBe('');
    expect(r(3)).toBe('');
  });

  it('a suspended floor\'s void is its well-ventilated air gap row, with no void note', async () => {
    const onApply = renderLayers({ elementMode: 'BuildingElementGround', elementPitchDeg: 180, groundFloorType: 'Suspended_floor' });
    fireEvent.click(await screen.findByRole('button', { name: 'Search assemblies…' }));
    fireEvent.click(screen.getByText('Suspended floor'));
    expect(onApply.mock.calls.at(-1)![0]).toMatchObject({ height_upper_surface: expect.any(Number) });
    expect(screen.getByRole('button', { name: 'Air gap, well ventilated' })).toBeInTheDocument();
    expect(screen.queryByText(/Above void/)).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Air gap, well ventilated' }));
    expect(screen.queryByText(/Underfloor void/)).not.toBeInTheDocument();
    expect(screen.queryByText('Void type')).not.toBeInTheDocument();
  });

  it('a saved build-up with fewer layers that does not fit is no removal: the element keeps its layers', async () => {
    const onApply = renderLayers({ elementMode: 'BuildingElementGround', elementPitchDeg: 180, groundFloorType: 'Suspended_floor' });
    fireEvent.click(await screen.findByRole('button', { name: 'Search assemblies…' }));
    fireEvent.click(screen.getByText('Suspended floor'));
    expect(onApply).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('button', { name: 'Suspended floor' }));
    fireEvent.click(screen.getByText('Insulated floor'));
    expect(screen.getByText('Only layers with a ventilated void apply.')).toBeInTheDocument();
    expect(onApply).toHaveBeenCalledTimes(1);
  });

  it('carries no explanatory copy', async () => {
    renderLayers({ elementMode: 'BuildingElementPartyWall' });
    await screen.findByRole('button', { name: 'Search assemblies…' });
    expect(screen.queryByText(/How it.s calculated/)).not.toBeInTheDocument();
    expect(screen.queryByText(/dwelling-side half construction/)).not.toBeInTheDocument();
    const layers = document.querySelector('[data-assembly-layers]') as HTMLElement;
    expect(within(layers).queryByText(/Only use these when/)).not.toBeInTheDocument();
  });
});

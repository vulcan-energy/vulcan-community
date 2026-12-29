// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import React from 'react';
import { act, cleanup, fireEvent, render, renderHook, screen, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { createGeometryStore, GeometryStoreProvider } from '../../stores/geometryStore';
import { ownMaterial } from '../../lib/assemblyUserLibrary';
import type { BundledAssemblyLibrary } from '../../lib/assemblyLibrary';
import type { MaterialRow } from '../../lib/assemblyTypes';

const mocks = vi.hoisted(() => ({ upsertUserMaterial: vi.fn(), showNotice: vi.fn(), replaceMaterial: vi.fn(), deleteMaterial: vi.fn(), materialUse: vi.fn() }));
vi.mock('../../lib/ownMaterialChange', async (original) => ({ ...(await original<object>()), replaceMaterial: mocks.replaceMaterial, deleteMaterial: mocks.deleteMaterial, materialUse: mocks.materialUse }));
vi.mock('../../lib/assemblyLibrary', async (original) => ({ ...(await original<object>()), upsertUserMaterial: mocks.upsertUserMaterial }));
vi.mock('../../lib/undoToast', async (original) => ({ ...(await original<object>()), showNotice: mocks.showNotice }));

import { MaterialSelect, useKeepMaterial } from '../MaterialSelect';

// The other tests of Add give no file to write to.
it('a material that the file does not take is still in the open library, and Vulcan says so', async () => {
  const store = createGeometryStore();
  store.setState({ bundledAssemblyLibrary: { materialsById: new Map(), cavityResistanceByType: new Map(), cavityRows: [], examples: [], materialCategories: [] } as BundledAssemblyLibrary });
  mocks.upsertUserMaterial.mockRejectedValue(new Error('disk full'));
  const { result } = renderHook(() => useKeepMaterial(), { wrapper: ({ children }) => <GeometryStoreProvider store={store}>{children}</GeometryStoreProvider> });
  const material = ownMaterial({ name: 'Hemp board', lambda_W_mK: 0.041 });
  await act(async () => result.current(material));
  expect(store.getState().bundledAssemblyLibrary!.materialsById.get(material.id)).toEqual(material);
  expect(mocks.showNotice).toHaveBeenCalledWith(expect.stringMatching(/^You can use Hemp board in this model, but Vulcan did not save it for other models: .*\.$/), { at: 'page', error: true });
});

describe('Edit', () => {
  const PIR: MaterialRow = { id: 'mat.iso.cellular_polyisocyanurate', name: 'Cellular Polyisocyanurate', shortName: 'PIR', category: 'insulation', lambda_W_mK: 0.023 };
  const QUILT: MaterialRow = { id: 'mat.quilt', name: 'Quilt', shortName: 'Quilt', category: 'insulation', lambda_W_mK: 0.04 };
  const board = ownMaterial({ name: 'GA4000', insulation: 'PIR', lambda_W_mK: 0.022, volumetric_heat_capacity_MJ_m3K: 0.05 });
  const lime = ownMaterial({ name: 'Lime', lambda_W_mK: 0.7 });
  const chalk = ownMaterial({ ...lime, name: 'Chalk' });
  const wool = ownMaterial({ name: 'Wool', insulation: 'Other', lambda_W_mK: 0.035 });
  const open = (value: string, use: Promise<string> = Promise.resolve(''), onAdd = vi.fn()) => {
    vi.clearAllMocks();
    mocks.materialUse.mockReturnValue(use);
    const library = { materialsById: new Map([PIR, QUILT, board, lime, chalk, wool].map((m) => [m.id, m])), cavityResistanceByType: new Map(), cavityRows: [], examples: [], materialCategories: [] } as BundledAssemblyLibrary;
    const store = createGeometryStore();
    store.setState({ bundledAssemblyLibrary: library } as never);
    const onChange = vi.fn();
    render(<GeometryStoreProvider store={store}><MaterialSelect aria-label="Material" library={library} value={value} use="layer" onChange={onChange} onAdd={onAdd} otherSections={[{ title: 'Air gaps', options: [{ value: 'gap', label: 'Air gap' }] }]} /></GeometryStoreProvider>);
    return onChange;
  };
  const openList = (...props: Parameters<typeof open>) => {
    const onChange = open(...props);
    fireEvent.click(screen.getByRole('button', { name: 'Material' }));
    for (const group of screen.getAllByRole('group')) for (const header of within(group).queryAllByRole('button', { expanded: false })) fireEvent.click(header);
    return onChange;
  };
  const edit = async (name: string) => {
    fireEvent.click(screen.getByRole('button', { name: `Edit ${name}` }));
    await screen.findByRole('form');
  };
  const type = (label: RegExp | string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });
  const save = () => fireEvent.click(screen.getByRole('button', { name: 'Save' }));

  it('is beside the chosen material, with the list closed, and there is none for an air gap or no material', async () => {
    for (const value of ['gap', '']) {
      open(value);
      expect(screen.queryByRole('button', { name: /^Edit/ })).not.toBeInTheDocument();
      cleanup();
    }
    open(wool.id);
    await edit('Wool');
    expect(screen.getByLabelText(/^Thermal conductivity/)).toHaveValue('0.035');
    expect(screen.getByRole('button', { name: 'Save' })).toBeInTheDocument();
    expect(screen.queryByRole('listbox')).not.toBeInTheDocument();
  });

  it('is on the materials of the assessor only in the list, and opens the form of Add with the values', async () => {
    const onChange = openList('', Promise.resolve('Wall (S) and Wall (N)'));
    expect(screen.getAllByRole('button', { name: /^Edit / }).map((b) => b.getAttribute('aria-label'))).toEqual(['Edit Chalk', 'Edit GA4000', 'Edit Lime', 'Edit Wool']);
    await edit('GA4000');
    expect(screen.getByLabelText('Type of insulation')).toHaveValue('PIR');
    expect(screen.getByText('Used in Wall (S) and Wall (N). Save changes it there. You can delete it when nothing uses it.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Delete' })).toBeDisabled();
    type('Material name', 'Celotex GA4000');
    save();
    // With the type and the heat capacity that it had.
    const [, was, now, use] = mocks.replaceMaterial.mock.calls[0] as [unknown, MaterialRow, MaterialRow, string];
    expect(use).toBe('Wall (S) and Wall (N)');
    expect((mocks.materialUse.mock.calls[0] as [unknown, MaterialRow])[1]).toBe(was);
    expect(was).toBe(board);
    expect(now).toEqual(ownMaterial({ ...board, name: 'Celotex GA4000' }));
    expect(onChange).not.toHaveBeenCalled();
    expect(screen.queryByRole('form')).not.toBeInTheDocument();
  });

  it.each(['', '0', '-0.04', '501', 'abc', '0,04'])('refuses a λ of "%s" with its fix, and keeps what was typed', async (text) => {
    openList('');
    await edit('Wool');
    type(/^Thermal conductivity/, text);
    save();
    expect(screen.getByText('Enter a thermal conductivity above 0, up to 500 W/m·K, with a point for decimals.')).toBeInTheDocument();
    expect(screen.getByLabelText(/^Thermal conductivity/)).toHaveValue(text);
    expect(mocks.replaceMaterial).not.toHaveBeenCalled();
  });

  it('beside a material of the library starts one of the assessor, for this place only', async () => {
    const onAdd = vi.fn();
    const onChange = open(QUILT.id, undefined, onAdd);
    await edit('Quilt');
    expect(screen.getByText('Vulcan adds it as your own material and uses it only here.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Delete' })).not.toBeInTheDocument();
    type('Material name', 'Wool');
    type(/^Thermal conductivity/, '0.035');
    fireEvent.click(screen.getByRole('button', { name: 'Add material' }));
    // The assessor has this one: another layer takes it too, and nothing else changes.
    expect(onAdd).toHaveBeenCalledWith(wool);
    expect(onChange).toHaveBeenCalledWith(wool.id, wool);
    expect(mocks.replaceMaterial).not.toHaveBeenCalled();
  });

  it('refuses the name and values of another material, and changes nothing where nothing was typed', async () => {
    openList('');
    await edit('Wool');
    save();
    expect(mocks.replaceMaterial).not.toHaveBeenCalled();
    cleanup();
    openList('');
    await edit('Lime');
    type('Material name', 'Chalk');
    save();
    expect(screen.getByText('Another material has this name and these values. Change the name.')).toBeInTheDocument();
    expect(mocks.replaceMaterial).not.toHaveBeenCalled();
    // One name with two λ is two materials, as with Add.
    type(/^Thermal conductivity/, '0.6');
    save();
    expect(mocks.replaceMaterial).toHaveBeenCalledTimes(1);
  });

  it('asks the type of insulation only at a λ of insulation, and does not guess it', async () => {
    const onAdd = vi.fn();
    openList('');
    await edit('Lime');
    expect(screen.queryByLabelText('Type of insulation')).not.toBeInTheDocument();
    type(/^Thermal conductivity/, '0.03');
    save();
    expect(screen.getByText('Choose the type of insulation.')).toBeInTheDocument();
    expect(mocks.replaceMaterial).not.toHaveBeenCalled();
    expect([...screen.getByLabelText<HTMLSelectElement>('Type of insulation').options].map((o) => o.textContent)).toEqual(expect.arrayContaining(['Mineral wool', 'Fibreglass', 'EPS', 'XPS', 'PIR', 'PUR', 'Other']));
    type('Type of insulation', 'EPS');
    save();
    expect(mocks.replaceMaterial.mock.calls[0]![2]).toMatchObject({ insulation: 'EPS', lambda_W_mK: 0.03 });
    cleanup();
    // One from the library starts with the type of its id, and loses it with a λ of masonry.
    open(PIR.id, undefined, onAdd);
    await edit(PIR.name);
    expect(screen.getByLabelText('Type of insulation')).toHaveValue('PIR');
    type(/^Thermal conductivity/, '0.7');
    fireEvent.click(screen.getByRole('button', { name: 'Add material' }));
    expect((onAdd.mock.calls[0] as [MaterialRow])[0].insulation).toBeUndefined();
  });

  it('asks at a λ of insulation boards too, where the material can also be no insulation', async () => {
    openList('');
    await edit('Lime');
    const field = () => screen.getByLabelText<HTMLSelectElement>('Type of insulation');
    type(/^Thermal conductivity/, '0.081');
    expect(screen.queryByLabelText('Type of insulation')).not.toBeInTheDocument();
    type(/^Thermal conductivity/, '0.06');
    expect(field()).toHaveDisplayValue('Not an insulation');
    // Below 0.05 it is one.
    type(/^Thermal conductivity/, '0.049');
    save();
    expect(screen.getByText('Choose the type of insulation.')).toBeInTheDocument();
    type('Type of insulation', 'Other');
    type(/^Thermal conductivity/, '0.05');
    save();
    expect(mocks.replaceMaterial.mock.calls[0]![2]).toMatchObject({ insulation: 'Other', lambda_W_mK: 0.05 });
    cleanup();
    // A new one, or one from the library that is no insulation there: the assessor says it.
    const onAdd = vi.fn();
    openList(PIR.id, undefined, onAdd);
    fireEvent.change(screen.getByPlaceholderText('Search name or λ'), { target: { value: 'Wood fibre' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add "Wood fibre"' }));
    type(/^Thermal conductivity/, '0.06');
    fireEvent.click(screen.getByRole('button', { name: 'Add material' }));
    expect(screen.getByText('Choose the type of insulation.')).toBeInTheDocument();
    type('Type of insulation', 'Not an insulation');
    fireEvent.click(screen.getByRole('button', { name: 'Add material' }));
    expect((onAdd.mock.calls[0] as [MaterialRow])[0]).toMatchObject({ name: 'Wood fibre', insulation: undefined });
  });

  it('has Delete off where Vulcan cannot read the saved junctions, and says so', async () => {
    openList('', Promise.reject(new Error('bad file')));
    await edit('Lime');
    expect(screen.getByText('Vulcan cannot read your saved junctions, so you cannot delete it.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Delete' })).toBeDisabled();
  });

  it('deletes one that nothing uses, and the place that had it chosen goes blank', async () => {
    const onChange = open(lime.id);
    await edit('Lime');
    fireEvent.click(screen.getByRole('button', { name: 'Delete' }));
    expect(mocks.deleteMaterial.mock.calls[0]![1]).toBe(lime);
    expect(onChange).toHaveBeenCalledWith('', undefined);
  });
});

// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import coreSchema from '../../../../../data/schemas/core-input.schema.json';
import fhsSchema from '../../../../../data/schemas/input_fhs.schema.json';
import { GeometryEditorServicePortsProvider } from '../../../../geometry-editor-host/src/editorServicePorts';
import {
  unavailableGeometryWorkspaceResourcePort,
  type GeometryWorkspaceResourcePort,
} from '../../../../geometry-editor-host/src/workspaceResourcePort';
import { emptyGeometryInspectorContributions } from '../../../../geometry-editor-host/src/inspectorContributions';
import { canonicalGeometrySchemaPort, configureGeometrySchemaAssetSource, resetGeometrySchemaAssetsForTests } from '../../lib/geometrySchemaPort';
import { ElementCreator } from '../ElementCreator';
import { UndoToast } from '../UndoToast';
import type { Element } from '../../geometry/types';
import type { FabricPreset } from '../../lib/fabricPreset';
import { createGeometryStore, GeometryStoreProvider } from '../../stores/geometryStore';
import { currentUndoToast, dismissUndoToast } from '../../lib/undoToast';
import { fabricPresetRowRequest } from '../../lib/fieldSource';
import { elementFabricU } from '../../lib/assemblyFabric';
import { registerFakeAssemblyFabric } from '../../lib/__tests__/fakeAssemblyFabric';
import { registerFakeFabricPresets, STATED_FABRIC_VALUES } from '../../lib/__tests__/fakeFabricPresets';

registerFakeFabricPresets();
registerFakeAssemblyFabric();

beforeAll(async () => {
  configureGeometrySchemaAssetSource({ loadText: async (mode) => JSON.stringify(mode === 'fhs' ? fhsSchema : coreSchema) });
  await Promise.all([canonicalGeometrySchemaPort.preload('core'), canonicalGeometrySchemaPort.preload('fhs')]);
});
afterAll(() => resetGeometrySchemaAssetsForTests());

afterEach(() => {
  vi.restoreAllMocks();
  dismissUndoToast();
});

const FILE = {
  Zone: { 'zone 1': { BuildingElement: {
    'wall 0': { type: 'BuildingElementOpaque', pitch: 90, u_value: 0.18 },
    'window 0': { type: 'BuildingElementTransparent', u_value: 1.2, g_value: 0.75 },
  } } },
};
const model: FabricPreset = {
  name: 'Standard template', family: 'fhs', version: 3, values: STATED_FABRIC_VALUES,
  presets: [
    { id: 'tc', row: 'wall', name: 'Timber-clad wall', values: { u_value: 0.22, colour: 'Light' }, file: 'timber_clad_wall.json' },
    { id: 'rw', row: 'wall', name: 'Render wall', values: { u_value: 0.24 } },
    { id: 'p7', row: 'window', name: 'Plot 7 window', values: { u_value: 1.4, frame_area_fraction: 0.2 }, copied: { width: 1.2, height: 1.5, base_height: 0.9 } },
  ],
};
const line = [{ x: 0, y: 0, z: 0 }, { x: 4, y: 0, z: 0 }];
const wall = (id: string, extra: Record<string, unknown> = {}) => ({
  id, name: id === 's' ? 'Wall (S)' : `Wall ${id}`, type: 'BuildingElementOpaque', zoneId: 'z', floorId: '0', pitch: 90, orientation360: 180,
  width: 4, height: 2.4, area: 9.6, coordinates: line, extra_json: extra,
}) as unknown as Element;

function workspace(files: Record<string, string> = {}): GeometryWorkspaceResourcePort {
  return {
    ...unavailableGeometryWorkspaceResourcePort,
    availability: 'available',
    list: async () => [],
    exists: async (path) => path in files,
    readText: async (path) => {
      if (path in files) return files[path]!;
      throw Object.assign(new Error(`no ${path}`), { name: 'NotFoundError' });
    },
    ensureDirectory: async () => undefined,
    writeText: vi.fn(async (path: string, text: string) => { files[path] = text; }),
    removeFile: vi.fn(async (path: string) => { delete files[path]; }),
  };
}

function open(elements: Record<string, Element>, selected: string, port = workspace(), opened?: ReturnType<typeof createGeometryStore>) {
  const store = opened ?? createGeometryStore({ defaultDefaultsPath: null, schemaPort: canonicalGeometrySchemaPort });
  if (!opened) store.setState({
    elementsById: elements, elementIds: Object.keys(elements), defaultsLoading: false, defaultsJson: FILE as never,
    defaultsPath: 'input/defaults/defaults_template.json', fabricPreset: model,
    zones: [{ id: 'z', name: 'Zone', floorArea: 30, height: 2.4 }],
  } as never);
  render(
    <GeometryEditorServicePortsProvider schemaPort={canonicalGeometrySchemaPort} workspaceResourcePort={port}>
      <GeometryStoreProvider store={store}>
        <UndoToast />
        <ElementCreator selection={{ type: 'element', id: selected } as never} setSelection={vi.fn()} useCard={false}
          workspaceResourcePort={port} inspectorContributions={emptyGeometryInspectorContributions} />
      </GeometryStoreProvider>
    </GeometryEditorServicePortsProvider>,
  );
  const extra = (id: string) => store.getState().elementsById[id]!.extra_json as Record<string, unknown>;
  return { store, extra, port };
}

const chooser = () => screen.findByRole('button', { name: /^Preset: / });
const menu = async () => {
  fireEvent.click(await chooser());
  return screen.getByRole('menu', { name: 'Presets' });
};
const toast = () => document.querySelector('.undo-toast') as HTMLElement;

describe('the preset chooser in the name row', () => {
  it('sits beside the name, with no caption; its menu lists the dwelling presets of the kind with their key values', async () => {
    open({ s: wall('s', { preset_id: 'tc' }) }, 's');
    expect(await chooser()).toHaveTextContent('Timber-clad wall');
    expect(screen.queryByText(/^Edit Element$/i)).not.toBeInTheDocument();
    expect(screen.queryByText('Preset', { selector: '.element-label' })).not.toBeInTheDocument();
    const list = await menu();
    expect(within(list).getAllByRole('menuitemradio').map((item) => item.textContent)).toEqual([
      'Standard templateU 0.18', 'Timber-clad wallU 0.22', 'Render wallU 0.24',
    ]);
    expect(within(list).getAllByRole('menuitem').map((item) => item.textContent)).toEqual(['Edit Timber-clad wall…', 'Save as preset…']);
    // Edit opens the preset's row in the Fabric tab.
    const opened = vi.fn();
    window.addEventListener('open-global-settings', opened);
    fireEvent.click(within(list).getByRole('menuitem', { name: 'Edit Timber-clad wall…' }));
    window.removeEventListener('open-global-settings', opened);
    expect(opened).toHaveBeenCalled();
    expect(fabricPresetRowRequest(true)).toEqual({ row: 'wall', id: 'tc' });
  });

  it('keeps the element own values when it chooses another preset, and offers to clear them, with Undo', async () => {
    const { store, extra } = open({ s: wall('s', { preset_id: 'tc', u_value: 0.2 }) }, 's');
    fireEvent.click(within(await menu()).getByRole('menuitemradio', { name: /Render wall/ }));
    expect(extra('s')).toEqual({ preset_id: 'rw', u_value: 0.2 });
    expect(toast()).toHaveTextContent('Wall (S) now uses Render wall. It keeps its own U-value, 0.2.');
    fireEvent.click(within(toast()).getByRole('button', { name: 'Clear own values' }));
    expect(extra('s')).toEqual({ preset_id: 'rw' });
    expect(toast()).toHaveTextContent('Wall (S) now uses Render wall for every value the preset holds.');
    fireEvent.click(within(toast()).getByRole('button', { name: 'Undo' }));
    expect(extra('s')).toEqual({ preset_id: 'rw', u_value: 0.2 });
    act(() => store.getState().undo());
    expect(extra('s')).toEqual({ preset_id: 'tc', u_value: 0.2 });
  });

  it('gives a window the preset size and sill once, and says so', async () => {
    const window = {
      id: 'w', name: 'Window', type: 'BuildingElementTransparent', zoneId: 'z', floorId: '0', width: 1, height: 1, base_height: 1,
      frame_area_fraction: 0.25, coordinates: [{ x: 1, y: 0, z: 0 }, { x: 2, y: 0, z: 0 }], extra_json: {},
    } as unknown as Element;
    const { store } = open({ w: window }, 'w');
    fireEvent.click(within(await menu()).getByRole('menuitemradio', { name: /Plot 7 window/ }));
    expect(store.getState().elementsById.w).toMatchObject({ width: 1.2, height: 1.5, extra_json: { preset_id: 'p7' } });
    expect(toast()).toHaveTextContent('Window now uses Plot 7 window. Its size is now 1.2 × 1.5 m and its sill is now 0.9 m. It keeps its own frame area fraction, 0.25.');
  });

  it('updates its preset from the element after asking, names how many other elements change, and saves the preset file', async () => {
    const port = workspace();
    const { store, extra } = open({
      s: wall('s', { preset_id: 'tc', u_value: 0.2 }),
      n: wall('n', { preset_id: 'tc' }),
      e: wall('e', { preset_id: 'tc', u_value: 0.3 }),
    }, 's', port);
    fireEvent.click(within(await menu()).getByRole('menuitem', { name: '↻ Update Timber-clad wall from this wall' }));
    // Nothing changes until the answer.
    expect(store.getState().fabricPreset?.presets?.[0]?.values).toEqual({ u_value: 0.22, colour: 'Light' });
    expect(toast()).toHaveTextContent('Update Timber-clad wall from Wall (S)? The preset\'s U-value changes from 0.22 to 0.2. It changes 1 other external wall too: Show them');
    fireEvent.click(within(toast()).getByRole('button', { name: 'Update' }));
    expect(store.getState().fabricPreset?.presets?.[0]?.values).toEqual({ u_value: 0.2, colour: 'Light' });
    expect(extra('s')).toEqual({ preset_id: 'tc' });
    await waitFor(() => expect(toast()).toHaveTextContent('Updated Timber-clad wall from Wall (S). Saved as timber_clad_wall.json in your presets folder.'));
    expect(JSON.parse(vi.mocked(port.writeText).mock.calls[0]![1] as string)).toMatchObject({ label: 'Timber-clad wall', extra_json: { u_value: 0.2, colour: 'Light' } });
    fireEvent.click(within(toast()).getByRole('button', { name: 'Undo' }));
    expect(extra('s')).toEqual({ preset_id: 'tc', u_value: 0.2 });
    expect(store.getState().fabricPreset?.presets?.[0]?.values).toEqual({ u_value: 0.22, colour: 'Light' });
  });

  // A wall with its own four layers in the tester's session: the layers write its heat capacity and mass distribution.
  const layered = {
    vulcan_assembly_v1: {
      schemaVersion: 1, assemblyId: 'own', appliedAt: '2026-12-25T00:00:00.000Z', calculationEngineVersion: 'test',
      assemblySnapshot: { layers: [{ kind: 'solid', materialId: 'brick', thickness_m: 0.1, lambda_W_mK: 0.04 }], pitchDegrees: 90, elementMode: 'BuildingElementOpaque' },
      arealHeatCapacityWrittenToElement_J_m2K: 110000, massDistributionClass: 'I: Mass concentrated at internal side',
    },
    areal_heat_capacity: 'Medium', mass_distribution_class: 'I: Mass concentrated at internal side',
  };

  it('updates its preset with the U-value its layers give and its typed values: the wall keeps its layers and every value', async () => {
    const { store, extra } = open({ s: wall('s', { preset_id: 'tc', ...layered, colour: 'Dark' }) }, 's');
    fireEvent.click(within(await menu()).getByRole('menuitem', { name: '↻ Update Timber-clad wall from this wall' }));
    fireEvent.click(within(toast()).getByRole('button', { name: 'Update' }));
    expect(store.getState().fabricPreset?.presets?.[0]?.values).toEqual({
      u_value: elementFabricU(store.getState().elementsById.s!), colour: 'Dark',
      areal_heat_capacity: 'Medium', mass_distribution_class: layered.mass_distribution_class,
    });
    expect(extra('s')).toEqual({ preset_id: 'tc', ...layered, colour: 'Dark' });
    expect(toast()).toHaveTextContent('Updated Timber-clad wall from Wall (S). The preset holds the U-value, not the layers. Wall (S) keeps its own colour.');
  });

  it('updates a preset with no U-value from a wall with layers and no typed value, and then has nothing to update', async () => {
    const { store } = open({ s: wall('s', { preset_id: 'old', ...layered }) }, 's');
    act(() => store.getState().setFabricPreset({ ...model, presets: [{ id: 'old', row: 'wall', name: 'Old wall', values: { areal_heat_capacity: 'Medium', mass_distribution_class: layered.mass_distribution_class } }] }));
    fireEvent.click(within(await menu()).getByRole('menuitem', { name: '↻ Update Old wall from this wall' }));
    expect(toast()).toHaveTextContent(/^Update Old wall from Wall \(S\)\? The preset's U-value /);
    fireEvent.click(within(toast()).getByRole('button', { name: 'Update' }));
    expect(store.getState().fabricPreset?.presets?.[0]?.values.u_value).toBe(elementFabricU(store.getState().elementsById.s!));
    expect(within(await menu()).queryByRole('menuitem', { name: /Update/ })).not.toBeInTheDocument();
  });

  it('updates a ground floor preset with the resistance its layers give, and does not call it the floor\'s own', async () => {
    const floor = { ...wall('g', { ...layered, thermal_resistance_floor_construction: 2.5, vulcan_assembly_v1: { ...layered.vulcan_assembly_v1, thermalResistanceConstruction_m2K_W: 2.5 } }),
      name: 'Floor', type: 'BuildingElementGround', pitch: 180, coordinates: [...line, { x: 4, y: 4, z: 0 }] } as unknown as Element;
    const { store } = open({ g: floor }, 'g');
    fireEvent.click(within(await menu()).getByRole('menuitem', { name: /Update/ }));
    fireEvent.click(within(toast()).getByRole('button', { name: 'Update' }));
    expect(store.getState().fabricPreset?.values.ground_floor).toMatchObject({ thermal_resistance_floor_construction: 2.5 });
    expect(toast()).toHaveTextContent('from Floor. The preset holds the resistance, not the layers.');
    expect(toast()).not.toHaveTextContent('keeps its own');
  });

  const saveAs = async (value: string) => {
    fireEvent.click(within(await menu()).getByRole('menuitem', { name: 'Save as preset…' }));
    const name = screen.getByRole('textbox', { name: 'Name of the new preset' });
    fireEvent.change(name, { target: { value } });
    fireEvent.keyDown(name, { key: 'Enter' });
  };

  // The tester's roof: the next slope took the preset's heat capacity and no U-value.
  it('gives the next slope the U-value that the layers of the first give; the first keeps its layers and every value', async () => {
    const slope = (id: string, extra: Record<string, unknown> = {}) => ({ ...wall(id, extra), name: `Slope ${id}`, pitch: 40,
      coordinates: [{ x: 0, y: 0, z: 2 }, { x: 4, y: 0, z: 2 }, { x: 4, y: 3, z: 4 }, { x: 0, y: 3, z: 4 }] }) as unknown as Element;
    // Layers with no density give no heat capacity and no typed mass class: both are the slope's own.
    const { arealHeatCapacityWrittenToElement_J_m2K: _none, ...light } = layered.vulcan_assembly_v1;
    const own = { vulcan_assembly_v1: light, areal_heat_capacity: 'Medium', mass_distribution_class: 'E: Mass concentrated at external side', colour: 'Dark' };
    const { store, extra } = open({ a: slope('a', own), b: slope('b') }, 'a');
    await saveAs('Insulated rafters');
    await waitFor(() => expect(store.getState().fabricPreset?.presets).toHaveLength(4));
    const added = store.getState().fabricPreset!.presets![3]!;
    const u = elementFabricU(store.getState().elementsById.a!);
    expect(u).toBeGreaterThan(0);
    expect(added.values).toMatchObject({ u_value: u, areal_heat_capacity: 'Medium', mass_distribution_class: own.mass_distribution_class });
    expect(added).not.toHaveProperty('copied');
    expect(extra('a')).toEqual({ ...own, preset_id: added.id });
    expect(toast()).toHaveTextContent('The preset holds the U-value, not the layers.');
    cleanup();
    open({}, 'b', workspace(), store);
    fireEvent.click(within(await menu()).getByRole('menuitemradio', { name: /Insulated rafters/ }));
    expect(extra('b')).toEqual({ preset_id: added.id });
  });

  it('does not save a preset from layers that give no U-value, and says why', async () => {
    const blank = { ...layered.vulcan_assembly_v1, assemblySnapshot: { ...layered.vulcan_assembly_v1.assemblySnapshot, layers: [{ kind: 'solid', materialId: 'brick', thickness_m: 0.1 }] } };
    const { store } = open({ s: wall('s', { preset_id: 'tc', vulcan_assembly_v1: blank, colour: 'Dark' }) }, 's');
    fireEvent.click(within(await menu()).getByRole('menuitem', { name: /Update/ }));
    expect(toast()).toHaveTextContent('Timber-clad wall was not updated: the layers of Wall (S) give no U-value. Layer 1: its material has no conductivity.');
    expect(store.getState().fabricPreset).toBe(model);
    await saveAs('Brick wall');
    await waitFor(() => expect(toast()).toHaveTextContent('Brick wall was not saved: the layers of Wall (S) give no U-value. Layer 1: its material has no conductivity.'));
    expect(store.getState().fabricPreset?.presets).toHaveLength(3);
    // A preset saved with none, before this, shows what it lacks.
    act(() => store.getState().setFabricPreset({ ...model, presets: [{ id: 'old', row: 'wall', name: 'Old wall', values: { areal_heat_capacity: 'Medium' } }] }));
    fireEvent.keyDown(screen.getByRole('textbox', { name: 'Name of the new preset' }), { key: 'Escape' });
    expect(within(await menu()).getByRole('menuitemradio', { name: /Old wall/ })).toHaveTextContent('no U-value');
  });

  it('saves a wall with layers as a preset: the wall keeps its layers', async () => {
    const { store, extra } = open({ s: wall('s', { ...layered, colour: 'Dark' }) }, 's');
    await saveAs('Brick wall');
    await waitFor(() => expect(store.getState().fabricPreset?.presets).toHaveLength(4));
    const added = store.getState().fabricPreset!.presets![3]!;
    expect(added.values).toMatchObject({ colour: 'Dark', areal_heat_capacity: 'Medium' });
    expect(extra('s')).toEqual({ preset_id: added.id, ...layered, colour: 'Dark' });
    fireEvent.click(within(toast()).getByRole('button', { name: 'Undo' }));
    expect(extra('s')).toEqual({ ...layered, colour: 'Dark' });
    expect(store.getState().fabricPreset?.presets).toHaveLength(3);
  });

  it('a typed U-value over layers set aside goes to the preset, and the wall does not go back to those layers', async () => {
    const { store, extra } = open({ s: wall('s', { preset_id: 'tc', u_value: 0.2, _vulcan_assembly_v1_overridden: layered.vulcan_assembly_v1 }) }, 's');
    fireEvent.click(within(await menu()).getByRole('menuitem', { name: '↻ Update Timber-clad wall from this wall' }));
    fireEvent.click(within(toast()).getByRole('button', { name: 'Update' }));
    expect(store.getState().fabricPreset?.presets?.[0]?.values).toMatchObject({ u_value: 0.2 });
    expect(extra('s').vulcan_assembly_v1).toBeUndefined();
    expect(toast()).toHaveTextContent('Updated Timber-clad wall from Wall (S). Wall (S) keeps its own U-value.');
  });

  it('Clear own values with a U-value typed over layers set aside gives the wall the preset\'s U-value, not those layers', async () => {
    const { store, extra } = open({ s: wall('s', { preset_id: 'tc', u_value: 0.2, _vulcan_assembly_v1_overridden: layered.vulcan_assembly_v1 }) }, 's');
    fireEvent.click(within(await menu()).getByRole('menuitemradio', { name: /Render wall/ }));
    const chosen = extra('s');
    fireEvent.click(within(toast()).getByRole('button', { name: 'Clear own values' }));
    expect(toast()).toHaveTextContent('Wall (S) now uses Render wall for every value the preset holds.');
    expect(extra('s')).toEqual({ preset_id: 'rw' });
    act(() => store.getState().undo());
    expect(extra('s')).toEqual(chosen);
  });

  it('updates nothing when the element took another preset before the answer', async () => {
    const { store } = open({ s: wall('s', { preset_id: 'tc', u_value: 0.2 }), n: wall('n', { preset_id: 'tc' }) }, 's');
    fireEvent.click(within(await menu()).getByRole('menuitem', { name: '↻ Update Timber-clad wall from this wall' }));
    act(() => store.getState().updateElement('s', { extra_json: { preset_id: 'rw', u_value: 0.2 } } as Partial<Element>));
    fireEvent.click(within(toast()).getByRole('button', { name: 'Update' }));
    expect(toast()).toHaveTextContent('Timber-clad wall was not updated: Wall (S) uses another preset now.');
    expect(store.getState().fabricPreset?.presets?.[0]?.values).toEqual({ u_value: 0.22, colour: 'Light' });
  });

  it('updates nothing when the preset is gone before the answer, and writes the preset as it is at the answer', async () => {
    const { store } = open({ s: wall('s', { preset_id: 'tc', u_value: 0.2 }) }, 's');
    fireEvent.click(within(await menu()).getByRole('menuitem', { name: '↻ Update Timber-clad wall from this wall' }));
    // A colour edited in the Fabric tab meanwhile stays.
    act(() => store.getState().setFabricPreset({ ...model, presets: [{ ...model.presets![0]!, values: { u_value: 0.22, colour: 'Dark' } }, ...model.presets!.slice(1)] }));
    fireEvent.click(within(toast()).getByRole('button', { name: 'Update' }));
    expect(store.getState().fabricPreset?.presets?.[0]?.values).toEqual({ u_value: 0.2, colour: 'Dark' });
    act(() => store.getState().updateElement('s', { extra_json: { preset_id: 'tc', u_value: 0.3 } } as Partial<Element>));
    fireEvent.click(within(await menu()).getByRole('menuitem', { name: '↻ Update Timber-clad wall from this wall' }));
    act(() => store.getState().setFabricPreset({ ...model, presets: model.presets!.slice(1) }));
    fireEvent.click(within(toast()).getByRole('button', { name: 'Update' }));
    expect(toast()).toHaveTextContent('Timber-clad wall was not updated: it is no longer in the model.');
  });

  it('saves the element as a new preset in the chooser place, which the element then follows', async () => {
    const port = workspace();
    const { store, extra } = open({ s: wall('s', { u_value: 0.2, colour: 'Dark' }) }, 's', port);
    fireEvent.click(within(await menu()).getByRole('menuitem', { name: 'Save as preset…' }));
    const name = screen.getByRole('textbox', { name: 'Name of the new preset' });
    fireEvent.change(name, { target: { value: 'Brick wall' } });
    fireEvent.keyDown(name, { key: 'Enter' });
    await waitFor(() => expect(store.getState().fabricPreset?.presets).toHaveLength(4));
    const added = store.getState().fabricPreset!.presets![3]!;
    expect(added).toMatchObject({ row: 'wall', name: 'Brick wall', values: { u_value: 0.2, colour: 'Dark' }, file: 'brick_wall.json' });
    expect(extra('s')).toEqual({ preset_id: added.id });
    expect(await chooser()).toHaveTextContent('Brick wall');
    await waitFor(() => expect(toast()).toHaveTextContent('Wall (S) now uses the new preset Brick wall. Saved as brick_wall.json in your presets folder.'));
  });

  it('refuses a preset name the kind has, keeping the name box open', async () => {
    open({ s: wall('s') }, 's');
    fireEvent.click(within(await menu()).getByRole('menuitem', { name: 'Save as preset…' }));
    const name = screen.getByRole('textbox', { name: 'Name of the new preset' });
    fireEvent.change(name, { target: { value: 'render wall' } });
    fireEvent.keyDown(name, { key: 'Enter' });
    await waitFor(() => expect(currentUndoToast()).toMatchObject({ message: 'A preset named "render wall" already exists. Choose another name.', error: true }));
    expect(screen.getByRole('textbox', { name: 'Name of the new preset' })).toHaveValue('render wall');
  });

  it('tags each field the preset gives "from <preset>", and an own value with the chip back to it', async () => {
    const { store } = open({ s: wall('s', { preset_id: 'tc' }) }, 's');
    expect((await screen.findAllByRole('button', { name: 'from Timber-clad wall' }, { timeout: 8000 })).length).toBeGreaterThan(0);
    expect(screen.queryByText(/default · Fabric/)).not.toBeInTheDocument();
    act(() => store.getState().updateElement('s', { extra_json: { preset_id: 'tc', u_value: 0.2 } } as Partial<Element>));
    const chip = await screen.findByRole('button', { name: /use Timber-clad wall, 0\.22/ });
    fireEvent.click(chip);
    expect(store.getState().elementsById.s!.extra_json).toEqual({ preset_id: 'tc' });
  });

  it('takes out a preset id the model does not have when the first preset is chosen', async () => {
    const { extra } = open({ s: wall('s', { preset_id: 'gone' }) }, 's');
    fireEvent.click(within(await menu()).getByRole('menuitemradio', { name: /Standard template/ }));
    expect(extra('s')).toEqual({});
  });

  it('asks about the value the elements take now: the first preset\'s own U-value', async () => {
    open({ s: wall('s', { u_value: 0.2 }) }, 's');
    fireEvent.click(within(await menu()).getByRole('menuitem', { name: '↻ Update Standard template from this wall' }));
    expect(toast()).toHaveTextContent('The preset\'s U-value changes from 0.18 to 0.2.');
  });

  it('shows no chooser on an internal wall: internal walls follow one preset', async () => {
    open({ i: { ...wall('i'), type: 'BuildingElementAdjacentConditionedSpace' } as Element }, 'i');
    await screen.findByDisplayValue('Wall i');
    expect(screen.queryByRole('button', { name: /^Preset: / })).not.toBeInTheDocument();
    // The header still says what the panel does.
    expect(document.querySelector('.element-editor-header__title')).toHaveTextContent(/^Edit$/);
  });
});

// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { GeometryEditorServicePortsProvider } from '../../../../geometry-editor-host/src/editorServicePorts';
import {
  unavailableGeometryWorkspaceResourcePort,
  type GeometryWorkspaceResourcePort,
} from '../../../../geometry-editor-host/src/workspaceResourcePort';
import { emptyGeometryInspectorContributions } from '../../../../geometry-editor-host/src/inspectorContributions';
import { canonicalGeometrySchemaPort } from '../../lib/geometrySchemaPort';
import { ElementCreator } from '../ElementCreator';
import type { Element } from '../../geometry/types';
import { createGeometryStore, GeometryStoreProvider } from '../../stores/geometryStore';
import { currentUndoToast, dismissUndoToast } from '../../lib/undoToast';

afterEach(() => {
  vi.restoreAllMocks();
  dismissUndoToast();
});

const libraryJson = JSON.stringify({ type: 'OnSiteGeneration', label: 'Typical 415 W panel', peak_power: 0.415 });

const userJson = JSON.stringify({ type: 'OnSiteGeneration', label: 'Roof panel', source: 'user', peak_power: 0.4 });
const presetDir = 'input/batch_parameters/element_presets';

function workspaceWith(writeText: GeometryWorkspaceResourcePort['writeText']): GeometryWorkspaceResourcePort {
  const files: Record<string, string> = {
    'input/batch_parameters/manifest.json': JSON.stringify({ element_presets: ['pv_typical.json'] }),
    [`${presetDir}/pv_typical.json`]: libraryJson,
    [`${presetDir}/roof_panel.json`]: userJson,
    [`${presetDir}/plot_7_8.json`]: JSON.stringify({ type: 'OnSiteGeneration', label: 'Plot 7-8', source: 'user', peak_power: 0.4 }),
  };
  return {
    ...unavailableGeometryWorkspaceResourcePort,
    availability: 'available',
    list: async () => ['pv_typical.json', 'roof_panel.json', 'plot_7_8.json'],
    exists: async (path) => path in files,
    readText: async (path) => {
      if (path in files) return files[path]!;
      throw new Error(`no ${path}`);
    },
    ensureDirectory: async () => undefined,
    writeText,
  };
}

function renderPv(workspace: GeometryWorkspaceResourcePort, extra: Record<string, unknown> = {}) {
  const pv = {
    id: 'pv', type: 'OnSiteGeneration', name: 'Solar Panel', pitch: 35, orientation360: 180, peak_power: 0.415, extra_json: extra,
    coordinates: [{ x: 0, y: 0, z: 5 }, { x: 2, y: 0, z: 5 }, { x: 2, y: 1, z: 5 }, { x: 0, y: 1, z: 5 }],
  } as unknown as Element;
  const store = createGeometryStore({ defaultDefaultsPath: null, schemaPort: canonicalGeometrySchemaPort });
  store.setState({ elementsById: { pv }, elementIds: ['pv'], defaultsLoading: false } as never);
  render(
    <GeometryEditorServicePortsProvider schemaPort={canonicalGeometrySchemaPort} workspaceResourcePort={workspace}>
      <GeometryStoreProvider store={store}>
        <ElementCreator selection={{ type: 'global', id: 'pv' } as never} setSelection={vi.fn()} useCard={false}
          workspaceResourcePort={workspace} inspectorContributions={emptyGeometryInspectorContributions} />
      </GeometryStoreProvider>
    </GeometryEditorServicePortsProvider>,
  );
}

// The preset chooser's menu (PresetChooser), as for the other kinds.
async function openPresets() {
  fireEvent.click(await screen.findByRole('button', { name: /^Preset: / }));
}

async function saveAs(name: string) {
  await openPresets();
  fireEvent.click(screen.getByRole('menuitem', { name: 'Save as preset…' }));
  fireEvent.change(screen.getByPlaceholderText('Preset name'), { target: { value: name } });
  fireEvent.click(screen.getByRole('button', { name: 'Save the preset' }));
}

// A refused name stays in the open name box, so the user can change it and save again.
const expectNameKept = (name: string) => expect(screen.getByPlaceholderText('Preset name')).toHaveValue(name);

// The library presets are read-only: a new preset whose file name is a library file's must not replace it.
it('refuses a new preset name that writes over a library preset', async () => {
  const writeText = vi.fn(async () => undefined);
  const alert = vi.spyOn(window, 'alert').mockImplementation(() => undefined);
  renderPv(workspaceWith(writeText));
  await saveAs('PV Typical');
  await vi.waitFor(() => expect(alert).toHaveBeenCalledWith('"PV Typical" is a library preset. Choose another name.'));
  expect(writeText).not.toHaveBeenCalled();
  expectNameKept('PV Typical');
});

it('saves a new preset under a name no library file has', async () => {
  const writeText = vi.fn(async () => undefined);
  const alert = vi.spyOn(window, 'alert').mockImplementation(() => undefined);
  renderPv(workspaceWith(writeText));
  await saveAs('My panel');
  await vi.waitFor(() => expect(writeText).toHaveBeenCalledWith('input/batch_parameters/element_presets/my_panel.json', expect.any(String)));
  expect(alert).not.toHaveBeenCalled();
  await vi.waitFor(() => expect(screen.queryByPlaceholderText('Preset name')).toBeNull());
});

// Save as new never replaces a file: ↻ Update changes an existing preset.
it('refuses a new preset name whose file exists', async () => {
  const writeText = vi.fn(async () => undefined);
  const alert = vi.spyOn(window, 'alert').mockImplementation(() => undefined);
  renderPv(workspaceWith(writeText));
  await saveAs('Roof Panel');
  await vi.waitFor(() => expect(alert).toHaveBeenCalledWith('A preset named "Roof Panel" already exists. Choose another name.'));
  expect(writeText).not.toHaveBeenCalled();
  expectNameKept('Roof Panel');
});

it('says why a name with no letters or numbers is not saved', async () => {
  const writeText = vi.fn(async () => undefined);
  const alert = vi.spyOn(window, 'alert').mockImplementation(() => undefined);
  renderPv(workspaceWith(writeText));
  await saveAs('???');
  await vi.waitFor(() => expect(alert).toHaveBeenCalledWith('Use letters or numbers in the preset name.'));
  expect(writeText).not.toHaveBeenCalled();
  expectNameKept('???');
});

// Two names that make one file name are two presets: the second must not take the first one's file.
it('refuses a new name whose file a preset with another name uses, and names that preset', async () => {
  const writeText = vi.fn(async () => undefined);
  const alert = vi.spyOn(window, 'alert').mockImplementation(() => undefined);
  renderPv(workspaceWith(writeText));
  await saveAs('Plot 7/8');
  await vi.waitFor(() => expect(alert).toHaveBeenCalledWith('"Plot 7/8" is too close to the name of the preset "Plot 7-8". Choose another name.'));
  expect(writeText).not.toHaveBeenCalled();
  expectNameKept('Plot 7/8');
});

it('saves a name in another script under its own letters', async () => {
  const writeText = vi.fn(async () => undefined);
  vi.spyOn(window, 'alert').mockImplementation(() => undefined);
  renderPv(workspaceWith(writeText));
  await saveAs('Стена');
  await vi.waitFor(() => expect(writeText).toHaveBeenCalledWith(`${presetDir}/стена.json`, expect.any(String)));
});

// A preset keeps the panel's own data, never what belongs to the one element it was saved from.
it('saves only the keys a preset carries', async () => {
  const writeText = vi.fn(async () => undefined);
  vi.spyOn(window, 'alert').mockImplementation(() => undefined);
  renderPv(workspaceWith(writeText), { inverter_type: 'string_inverter', _name_auto_sync: false, product_id: 'p1', _pv_base_height_user_override: true });
  await saveAs('My panel');
  await vi.waitFor(() => expect(writeText).toHaveBeenCalled());
  const saved = JSON.parse((writeText.mock.calls[0] as unknown as [string, string])[1]);
  expect(saved.extra_json).toEqual({ inverter_type: 'string_inverter' });
});

// A library preset's name is taken whatever file name it gives ("pv_typical.json" here).
it('refuses the name of a library preset whose file has another name', async () => {
  const writeText = vi.fn(async () => undefined);
  const alert = vi.spyOn(window, 'alert').mockImplementation(() => undefined);
  renderPv(workspaceWith(writeText));
  await vi.waitFor(() => expect(screen.getByText('None (manual)')).toBeInTheDocument());
  await saveAs('typical 415 W panel');
  await vi.waitFor(() => expect(alert).toHaveBeenCalledWith('"typical 415 W panel" is a library preset. Choose another name.'));
  expect(writeText).not.toHaveBeenCalled();
});

// A user's preset name is taken whatever file holds it ("plot_7_8.json" holds "Plot 7-8").
it('refuses the name of a user preset whose file has another name', async () => {
  const writeText = vi.fn(async () => undefined);
  const alert = vi.spyOn(window, 'alert').mockImplementation(() => undefined);
  renderPv(workspaceWith(writeText));
  await vi.waitFor(() => expect(screen.getByText('None (manual)')).toBeInTheDocument());
  await saveAs('plot 7-8');
  await vi.waitFor(() => expect(alert).toHaveBeenCalledWith('A preset named "plot 7-8" already exists. Choose another name.'));
  expect(writeText).not.toHaveBeenCalled();
});

// A preset action that fails says so in the editor's notice, with the reason: never only in the console.
it('says when a new preset is not saved, and why', async () => {
  const writeText = vi.fn(async () => { throw new DOMException('The file is locked.', 'NoModificationAllowedError'); });
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  renderPv(workspaceWith(writeText));
  await saveAs('My panel');
  await vi.waitFor(() => expect(currentUndoToast()?.message).toBe('The preset My panel was not saved: another program or tab is using it.'));
});

it('says when a preset is not updated, and why', async () => {
  const writeText = vi.fn(async () => { throw new DOMException('The file is locked.', 'NoModificationAllowedError'); });
  renderPv(workspaceWith(writeText), { _element_preset: 'roof_panel' });
  await openPresets();
  fireEvent.click(await screen.findByRole('menuitem', { name: '↻ Update Roof panel from this solar panel' }));
  await vi.waitFor(() => expect(currentUndoToast()?.message).toBe('The preset Roof panel was not updated: another program or tab is using it.'));
});

it('says when a preset cannot be opened, and why', async () => {
  const workspace = workspaceWith(vi.fn(async () => undefined));
  // The list reads the file; it fails to download when the preset is applied.
  let applying = false;
  const broken: GeometryWorkspaceResourcePort = {
    ...workspace,
    readText: async (path) => {
      if (path.endsWith('roof_panel.json') && applying) throw new DOMException('A requested file or directory could not be found.', 'NotFoundError');
      return workspace.readText(path);
    },
  };
  renderPv(broken);
  await vi.waitFor(() => expect(screen.getByText('None (manual)')).toBeInTheDocument());
  await openPresets();
  const option = await screen.findByRole('menuitemradio', { name: 'Roof panel' });
  applying = true;
  fireEvent.click(option);
  await vi.waitFor(() => expect(currentUndoToast()?.message).toBe('Vulcan could not open the preset Roof panel: it is not in your workspace folder.'));
});

it('says when a preset is not deleted, and why', async () => {
  const workspace = { ...workspaceWith(vi.fn(async () => undefined)), removeFile: async () => { throw new DOMException('The file is locked.', 'NoModificationAllowedError'); } };
  renderPv(workspace);
  await vi.waitFor(() => expect(screen.getByText('None (manual)')).toBeInTheDocument());
  await openPresets();
  fireEvent.click(await screen.findByRole('menuitem', { name: 'Delete Roof panel' }));
  fireEvent.click((await screen.findAllByRole('button', { name: 'Delete' })).at(-1)!);
  await vi.waitFor(() => expect(currentUndoToast()?.message).toBe('The preset Roof panel was not deleted: another program or tab is using it.'));
});

it('says a file error the browser names in plain words', async () => {
  const writeText = vi.fn(async () => { throw new DOMException('The request is not allowed by the user agent.', 'NotAllowedError'); });
  renderPv(workspaceWith(writeText));
  await saveAs('My panel');
  await vi.waitFor(() => expect(currentUndoToast()?.message).toBe('The preset My panel was not saved: Vulcan has no permission to use your workspace folder. Open the folder again.'));
});

it('says a failure it cannot name in plain words, and logs the error', async () => {
  const writeText = vi.fn(async () => { throw new TypeError('Failed to fetch'); });
  const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
  renderPv(workspaceWith(writeText));
  await saveAs('My panel');
  await vi.waitFor(() => expect(currentUndoToast()?.message).toBe('The preset My panel was not saved: Vulcan could not use it.'));
  expect(error).toHaveBeenCalled();
});

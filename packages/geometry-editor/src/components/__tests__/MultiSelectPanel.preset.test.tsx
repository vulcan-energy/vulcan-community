// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { expect, it } from 'vitest';
import { GeometryEditorServicePortsProvider } from '../../../../geometry-editor-host/src/editorServicePorts';
import { unavailableGeometryWorkspaceResourcePort } from '../../../../geometry-editor-host/src/workspaceResourcePort';
import { canonicalGeometrySchemaPort } from '../../lib/geometrySchemaPort';
import { MultiSelectPanel } from '../MultiSelectPanel';
import { UndoToast } from '../UndoToast';
import { createGeometryStore, GeometryStoreProvider } from '../../stores/geometryStore';
import { registerFakeFabricPresets, STATED_FABRIC_VALUES } from '../../lib/__tests__/fakeFabricPresets';

registerFakeFabricPresets();

it('sets one preset for several walls in one step, reading "2 values" while they follow different presets', async () => {
  const store = createGeometryStore({ defaultDefaultsPath: null });
  const zoneId = store.getState().createPlaceholderZone();
  const wall = (name: string, x: number, extra: Record<string, unknown>) => ({ type: 'BuildingElementOpaque', name, zoneId, height: 2.5, width: 4, area: 10,
    pitch: 90, base_height: 0, parent_element: null, coordinates: [{ x, y: 0, z: 0 }, { x: x + 4, y: 0, z: 0 }], extra_json: extra });
  store.getState().addElements([wall('Wall (S)', 0, { preset_id: 'tc' }), wall('Wall (N)', 4, { u_value: 0.3 })] as never);
  const ids = store.getState().elementIds;
  store.setState({
    defaultsJson: { Zone: { z: { BuildingElement: { 'wall 0': { type: 'BuildingElementOpaque', pitch: 90, u_value: 0.18 } } } } },
    selectedElementIds: ids, defaultsLoading: false, defaultsPath: 'input/defaults/defaults_template.json',
    fabricPreset: { name: 'Standard template', family: 'fhs', version: 3, values: STATED_FABRIC_VALUES, presets: [{ id: 'tc', row: 'wall', name: 'Timber-clad wall', values: { u_value: 0.22 } }] },
  } as never);
  render(
    <GeometryEditorServicePortsProvider schemaPort={canonicalGeometrySchemaPort} workspaceResourcePort={unavailableGeometryWorkspaceResourcePort}>
      <GeometryStoreProvider store={store}>
        <UndoToast />
        <MultiSelectPanel selectedElementIds={ids} onDelete={() => {}} />
      </GeometryStoreProvider>
    </GeometryEditorServicePortsProvider>,
  );
  const chooser = screen.getByRole('button', { name: 'Preset: 2 values' });
  fireEvent.click(chooser);
  fireEvent.click(within(screen.getByRole('menu', { name: 'Presets' })).getByRole('menuitemradio', { name: 'Timber-clad wall' }));
  const extra = (id: string) => store.getState().elementsById[id]!.extra_json;
  expect(ids.map(extra)).toEqual([{ preset_id: 'tc' }, { preset_id: 'tc', u_value: 0.3 }]);
  expect(screen.getByRole('button', { name: 'Preset: Timber-clad wall' })).toBeInTheDocument();
  expect(document.querySelector('.undo-toast')).toHaveTextContent('Wall (N) now uses Timber-clad wall. It keeps its own values.');
  // Choosing it again changes nothing: both follow it already.
  fireEvent.click(screen.getByRole('button', { name: 'Preset: Timber-clad wall' }));
  fireEvent.click(within(screen.getByRole('menu', { name: 'Presets' })).getByRole('menuitemradio', { name: 'Timber-clad wall' }));
  expect(document.querySelector('.undo-toast')).toHaveTextContent('Wall (N) now uses Timber-clad wall.');
  // The first preset states a U-value: Wall (N)'s own still overrides it.
  fireEvent.click(screen.getByRole('button', { name: 'Preset: Timber-clad wall' }));
  fireEvent.click(within(screen.getByRole('menu', { name: 'Presets' })).getByRole('menuitemradio', { name: 'Standard template' }));
  expect(document.querySelector('.undo-toast')).toHaveTextContent('2 external walls now use Standard template. Wall (N) keeps its own values.');
  act(() => store.getState().undo());
  act(() => store.getState().undo());
  expect(ids.map((id) => (extra(id) as Record<string, unknown>).preset_id)).toEqual(['tc', undefined]);
});

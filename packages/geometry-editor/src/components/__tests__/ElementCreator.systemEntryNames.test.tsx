// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import '@testing-library/jest-dom/vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import coreSchema from '../../../../../data/schemas/core-input.schema.json';
import fhsSchema from '../../../../../data/schemas/input_fhs.schema.json';
import { GeometryEditorServicePortsProvider } from '../../../../geometry-editor-host/src/editorServicePorts';
import { unavailableGeometryWorkspaceResourcePort, type GeometryWorkspaceResourcePort } from '../../../../geometry-editor-host/src/workspaceResourcePort';
import { emptyGeometryInspectorContributions } from '../../../../geometry-editor-host/src/inspectorContributions';
import { canonicalGeometrySchemaPort, configureGeometrySchemaAssetSource, resetGeometrySchemaAssetsForTests } from '../../lib/geometrySchemaPort';
import { currentUndoToast, dismissUndoToast } from '../../lib/undoToast';
import { createGeometryStore, GeometryStoreProvider } from '../../stores/geometryStore';
import { ElementCreator } from '../ElementCreator';
import type { Element } from '../../geometry/types';

afterEach(() => {
  cleanup();
  dismissUndoToast();
});

const heatSource = (id: string, name: string, zoneId: string, extra: Record<string, unknown>) => ({
  id, type: 'System', name, zoneId, subcategory: 'HeatSourceWet', parent_element: null, coordinates: [{ x: 0, y: 0, z: 0 }], extra_json: extra,
}) as unknown as Element;
const keyed = (key: string, power = 5) => ({ HeatSourceWet: { [key]: { type: 'HeatPump', power_max: power } } });

const files: Record<string, string> = {
  'input/batch_parameters/manifest.json': JSON.stringify({ heat_source_wet: ['hp.json'] }),
  'input/batch_parameters/heat_source_wet/hp.json': JSON.stringify(keyed('hp', 7)),
};
const workspace: GeometryWorkspaceResourcePort = {
  ...unavailableGeometryWorkspaceResourcePort,
  availability: 'available',
  list: async (path) => (path.endsWith('heat_source_wet') || path.endsWith('heat_source_wet/') ? ['hp.json'] : []),
  exists: async (path) => path in files,
  readText: async (path) => {
    if (path in files) return files[path]!;
    throw new Error(`no ${path}`);
  },
};

function renderSystem(elements: Element[], id: string, inspectorContributions = emptyGeometryInspectorContributions) {
  const store = createGeometryStore({ defaultDefaultsPath: null, schemaPort: canonicalGeometrySchemaPort });
  store.getState().asDocumentLoad(() => store.setState({
    zones: [{ id: 'z1', name: 'Zone 1', floorArea: 80, height: 2.5 }, { id: 'z2', name: 'Zone 2', floorArea: 40, height: 2.5 }],
    elementsById: Object.fromEntries(elements.map((element) => [element.id, element])), elementIds: elements.map((element) => element.id),
    defaultsLoading: false,
  } as never));
  render(
    <GeometryEditorServicePortsProvider schemaPort={canonicalGeometrySchemaPort} workspaceResourcePort={workspace}>
      <GeometryStoreProvider store={store}>
        <ElementCreator selection={{ type: 'element', id } as never} setSelection={vi.fn()} useCard={false}
          workspaceResourcePort={workspace} inspectorContributions={inspectorContributions as never} />
      </GeometryStoreProvider>
    </GeometryEditorServicePortsProvider>,
  );
  return store;
}

it('a preset picked for a source that an earlier Vulcan saved with a name in use is taken, under its own key', async () => {
  const store = renderSystem([
    heatSource('a', 'Heat Pump', 'z1', keyed('hp')), heatSource('b', 'Ground source', 'z1', keyed('source')),
    heatSource('c', 'Boiler', 'z2', keyed('Ground source')),
  ], 'b');
  const preset = await screen.findByRole('combobox', { name: /Preset/ });
  await vi.waitFor(() => expect(preset.querySelector('option[value="hp"]')).not.toBeNull());
  fireEvent.change(preset, { target: { value: 'hp' } });
  fireEvent.click(await screen.findByRole('button', { name: 'Continue' }));
  await vi.waitFor(() => expect(store.getState().elementsById.b.extra_json).toMatchObject(keyed('source', 7)));
  expect(currentUndoToast()).toBeNull();
});

describe('with the HEM:FHS schema', () => {
  beforeAll(async () => {
    configureGeometrySchemaAssetSource({ loadText: async (mode) => JSON.stringify(mode === 'fhs' ? fhsSchema : coreSchema) });
    await Promise.all([canonicalGeometrySchemaPort.preload('core'), canonicalGeometrySchemaPort.preload('fhs')]);
  });
  afterAll(() => resetGeometrySchemaAssetsForTests());

  it('a category change takes a key no other system uses', async () => {
    const tank = (id: string, name: string, zoneId: string, key: string) => ({
      id, type: 'System', name, zoneId, subcategory: 'PreHeatedWaterSource', parent_element: null, coordinates: [{ x: 0, y: 0, z: 0 }],
      extra_json: { PreHeatedWaterSource: { [key]: {} } },
    }) as unknown as Element;
    const store = renderSystem([
      tank('a', 'Pre-heat', 'z1', 'preheated tank'), heatSource('b', 'Solar tank', 'z1', keyed('hp')), tank('c', 'Thermal store', 'z2', 'Solar tank'),
    ], 'b');
    const category = await screen.findByRole('combobox', { name: /Category/ });
    await vi.waitFor(() => expect(category.querySelector('option[value="PreHeatedWaterSource"]')).not.toBeNull());
    fireEvent.change(category, { target: { value: 'PreHeatedWaterSource' } });
    const proceed = screen.queryByRole('button', { name: 'Continue' });
    if (proceed) fireEvent.click(proceed);
    await vi.waitFor(() => expect(store.getState().elementsById.b).toMatchObject({ subcategory: 'PreHeatedWaterSource' }));
    expect(currentUndoToast()).toBeNull();
    const held = Object.values(store.getState().elementsById).flatMap((e) => Object.keys((e.extra_json as Record<string, object>).PreHeatedWaterSource ?? {}));
    expect(new Set(held).size).toBe(held.length);
  });
});

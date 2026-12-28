// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { render, screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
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

const presetJson = JSON.stringify({ type: 'OnSiteGeneration', label: 'Typical 415 W panel', peak_power: 0.415 });
const workspace: GeometryWorkspaceResourcePort = {
  ...unavailableGeometryWorkspaceResourcePort,
  availability: 'available',
  list: async () => ['pv_typical.json'],
  readText: async (path) => {
    if (path.endsWith('element_presets/pv_typical.json')) return presetJson;
    throw new Error(`no ${path}`);
  },
};

// A PV panel drawn with a toolbar preset is a global object: its inspector shows that preset.
it('shows the preset a drawn PV panel was made with', async () => {
  const pv = {
    id: 'pv', type: 'OnSiteGeneration', name: 'Solar Panel', pitch: 35, orientation360: 180, peak_power: 0.415,
    coordinates: [{ x: 0, y: 0, z: 5 }, { x: 2, y: 0, z: 5 }, { x: 2, y: 1, z: 5 }, { x: 0, y: 1, z: 5 }],
    extra_json: { _element_preset: 'pv_typical' },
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
  expect(await screen.findByRole('button', { name: 'Preset: Typical 415 W panel' })).toBeInTheDocument();
});

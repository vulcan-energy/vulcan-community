// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { render, screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { GeometryEditorServicePortsProvider } from '../../../../geometry-editor-host/src/editorServicePorts';
import { unavailableGeometryWorkspaceResourcePort } from '../../../../geometry-editor-host/src/workspaceResourcePort';
import { emptyGeometryInspectorContributions } from '../../../../geometry-editor-host/src/inspectorContributions';
import { canonicalGeometrySchemaPort } from '../../lib/geometrySchemaPort';
import { ElementCreator } from '../ElementCreator';
import type { Element } from '../../geometry/types';
import { createGeometryStore, GeometryStoreProvider } from '../../stores/geometryStore';

// A bungalow's 2.4 m wall: HEM:EPC on an existing building takes its ceiling as 2.15 m.
const wall = {
  id: 'w', type: 'BuildingElementOpaque', name: 'Wall (S)', zoneId: 'z', pitch: 90, width: 8, height: 2.4,
  base_height: 0, orientation360: 180, coordinates: [{ x: 0, y: 0, z: 0 }, { x: 8, y: 0, z: 0 }], extra_json: {},
} as unknown as Element;

function renderWall(existingBuilding: boolean) {
  const port = { ...canonicalGeometrySchemaPort, targetRules: () => ({ hemDatabaseProducts: true, constructionBands: existingBuilding }) };
  const store = createGeometryStore({ defaultDefaultsPath: null, schemaPort: port });
  store.setState({ elementsById: { w: wall }, elementIds: ['w'], defaultsLoading: false } as never);
  if (existingBuilding) store.getState().setComplianceSettings({ IsExistingBuilding: true });
  render(
    <GeometryEditorServicePortsProvider schemaPort={port} workspaceResourcePort={unavailableGeometryWorkspaceResourcePort}>
      <GeometryStoreProvider store={store}>
        <ElementCreator selection={{ type: 'element', id: 'w' } as never} setSelection={vi.fn()} useCard={false}
          inspectorContributions={emptyGeometryInspectorContributions} />
      </GeometryStoreProvider>
    </GeometryEditorServicePortsProvider>,
  );
}

const note = 'Ceiling height 2.15 m';

it('shows the HEM:EPC ceiling height under a storey wall of an existing building', () => {
  renderWall(true);
  expect(screen.getByText(note)).toBeInTheDocument();
});

it('shows no ceiling height for a new build', () => {
  renderWall(false);
  expect(screen.queryByText(note)).not.toBeInTheDocument();
});

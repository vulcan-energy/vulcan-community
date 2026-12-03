// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { expect, it } from 'vitest';
import { GeometryEditorServicePortsProvider } from '../../../../geometry-editor-host/src/editorServicePorts';
import { unavailableGeometryWorkspaceResourcePort } from '../../../../geometry-editor-host/src/workspaceResourcePort';
import { canonicalGeometrySchemaPort } from '../../lib/geometrySchemaPort';
import { MultiSelectPanel } from '../MultiSelectPanel';
import { createGeometryStore, GeometryStoreProvider } from '../../stores/geometryStore';

it('moves walls drawn on F3 alone down to the empty ground floor', async () => {
  const store = createGeometryStore({ defaultDefaultsPath: null });
  const zoneId = store.getState().createPlaceholderZone();
  store.getState().addFloor('3', 0, false, 2);
  const wall = (name: string, x: number) => ({ type: 'BuildingElementOpaque', name, zoneId, height: 2.5, width: 4, area: 10,
    pitch: 90, base_height: 0, parent_element: null, coordinates: [{ x, y: 0, z: 2 }, { x: x + 4, y: 0, z: 2 }] });
  store.getState().addElements([wall('Wall (S)', 0), wall('Wall (S2)', 4)] as never);
  const ids = store.getState().elementIds;
  store.setState({ selectedElementIds: ids, defaultsLoading: false } as never);
  render(
    <GeometryEditorServicePortsProvider schemaPort={canonicalGeometrySchemaPort} workspaceResourcePort={unavailableGeometryWorkspaceResourcePort}>
      <GeometryStoreProvider store={store}>
        <MultiSelectPanel selectedElementIds={ids} onDelete={() => {}} />
      </GeometryStoreProvider>
    </GeometryEditorServicePortsProvider>,
  );
  const floor = screen.getAllByRole('combobox').find((select) => select.textContent?.includes('F3'))!;
  await userEvent.setup().selectOptions(floor, 'F1: Ground');
  expect(ids.map((id) => store.getState().elementsById[id]!.coordinates.every((point) => point.z === 0))).toEqual([true, true]);
});

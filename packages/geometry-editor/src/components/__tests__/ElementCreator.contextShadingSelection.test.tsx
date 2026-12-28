// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { GeometryEditorServicePortsProvider } from '../../../../geometry-editor-host/src/editorServicePorts';
import { unavailableGeometryWorkspaceResourcePort } from '../../../../geometry-editor-host/src/workspaceResourcePort';
import { emptyGeometryInspectorContributions } from '../../../../geometry-editor-host/src/inspectorContributions';
import { canonicalGeometrySchemaPort } from '../../lib/geometrySchemaPort';
import { ElementCreator } from '../ElementCreator';
import type { ContextShading } from '../../geometry/types';
import { CONTEXT_SHADING_NO_AREA, contextShadingLeftOut } from '../../lib/contextShadingGeometry';
import { createGeometryStore, GeometryStoreProvider } from '../../stores/geometryStore';

const L_BLOCK = [[9, 1], [13, 1], [13, 10], [2, 10], [2, 7], [9, 7]];

function openShading(type: 'global' | 'element', outline = L_BLOCK, extra_json?: Record<string, unknown>) {
  const block = {
    id: 'cs1', type: 'ContextShading', name: 'L neighbour', shading_type: 'obstacle', height: 6, parent_element: 'DefaultCentre',
    start_angle: 0, end_angle: 0, distance: 0,
    coordinates: outline.map(([x, y]) => ({ x, y, z: 0 })), ...(extra_json ? { extra_json } : {}),
  } as ContextShading;
  const floor = {
    id: 'f1', type: 'BuildingElementGround', name: 'Floor', zoneId: 'z1', floorId: 'ground',
    coordinates: [[0, 0], [8, 0], [8, 6], [0, 6]].map(([x, y]) => ({ x, y, z: 0 })),
  };
  const store = createGeometryStore({ defaultDefaultsPath: null, schemaPort: canonicalGeometrySchemaPort });
  store.setState({
    zones: [{ id: 'z1', name: 'Zone 1', floorArea: 48, height: 2.5 }],
    floors: [{ id: 'ground', name: 'Ground', zIndex: 0 }],
    elementsById: { cs1: block, f1: floor }, elementIds: ['cs1', 'f1'], defaultsLoading: false,
  } as never);
  const view = render(
    <GeometryEditorServicePortsProvider schemaPort={canonicalGeometrySchemaPort} workspaceResourcePort={unavailableGeometryWorkspaceResourcePort}>
      <GeometryStoreProvider store={store}>
        <ElementCreator selection={{ type, id: 'cs1' } as never} setSelection={vi.fn()} useCard={false}
          inspectorContributions={emptyGeometryInspectorContributions} />
      </GeometryStoreProvider>
    </GeometryEditorServicePortsProvider>,
  );
  return { store, view };
}

// The Elements list, the canvas and the draw tools select an External shading object with type 'global'.
it.each(['global', 'element'] as const)('shows the Directions table and Split for a %s selection', (type) => {
  openShading(type);
  return waitFor(() => {
    expect(screen.getByTestId('context-shading-directions')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Split into lines' })).toBeInTheDocument();
  });
});

// Points on one straight line: no directions to show or split. The form offers no Split and shows the outline's error once.
it('offers no Split on an outline with no area, and says why once', async () => {
  openShading('global', [[2, 9], [6, 9], [10, 9]]);
  await waitFor(() => expect(screen.getAllByText(CONTEXT_SHADING_NO_AREA)).toHaveLength(1));
  expect(screen.queryByRole('button', { name: 'Split into lines' })).toBeNull();
  expect(screen.queryByTestId('context-shading-directions')).toBeNull();
});

// A tree Vulcan found is left out of the run, and says so; the assessor includes it with In the run.
it('shows a tree Vulcan found as left out of the run, and includes it when the assessor chooses Yes', async () => {
  const { store } = openShading('global', L_BLOCK, { _shading_kind: 'tree', _in_run: false });
  const inRun = await screen.findByRole('combobox', { name: /In the run/ });
  expect((inRun as HTMLSelectElement).value).toBe('no');
  expect(screen.getByText('for a tree')).toBeInTheDocument();
  fireEvent.change(inRun, { target: { value: 'yes' } });
  const tree = store.getState().elementsById.cs1 as ContextShading;
  expect(contextShadingLeftOut(tree)).toBe(false);
  expect(tree.extra_json).toEqual({ _shading_kind: 'tree', _in_run: true });
  await waitFor(() => expect(screen.queryByText('for a tree')).toBeNull());
});

// An object the assessor drew is in the run, as drawn: the form adds no control for it.
it('offers no In the run control for an object the assessor drew', async () => {
  openShading('global');
  await screen.findByTestId('context-shading-directions');
  expect(screen.queryByRole('combobox', { name: /In the run/ })).toBeNull();
});

// A building left out of the run (Add nearby) shows the control, with no tree text.
it('shows In the run for a left-out object that is not a tree, with no tree tag', async () => {
  openShading('global', L_BLOCK, { _shading_kind: 'building', _in_run: false });
  const inRun = await screen.findByRole('combobox', { name: /In the run/ });
  expect((inRun as HTMLSelectElement).value).toBe('no');
  expect(screen.queryByText('for a tree')).toBeNull();
});

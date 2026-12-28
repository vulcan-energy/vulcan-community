// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { emptyGeometryInspectorContributions } from '../../../../geometry-editor-host/src/inspectorContributions';
import { ElementCreator } from '../ElementCreator';
import { GeometryEditorServicePortsProvider } from '../../../../geometry-editor-host/src/editorServicePorts';
import { unavailableGeometryWorkspaceResourcePort } from '../../../../geometry-editor-host/src/workspaceResourcePort';
import { canonicalGeometrySchemaPort } from '../../lib/geometrySchemaPort';
import { DEVELOPMENT_CONTEXT_SHADING_META_KEY } from '../../lib/developmentContextShading';
import { deleteChosenWithUndo } from '../../lib/deletionSet';
import { contextGeneratedSourceStem } from '../../lib/developmentContextShading';
import { MultiSelectPanel } from '../MultiSelectPanel';
import type { ContextShading, Element } from '../../geometry/types';
import { createGeometryStore, GeometryStoreProvider } from '../../stores/geometryStore';

const shading = (id: string, copy: boolean): ContextShading => ({
  id, name: id, type: 'ContextShading', shading_type: 'obstacle', start_angle: 10, end_angle: 40, distance: 5, height: 6,
  parent_element: 'DefaultCentre', coordinates: [{ x: 0, y: 10, z: 0 }, { x: 4, y: 10, z: 0 }, { x: 4, y: 12, z: 0 }],
  ...(copy ? { extra_json: { [DEVELOPMENT_CONTEXT_SHADING_META_KEY]: { version: 1, projectId: 'site', activeStem: 'plot-a', sourceStem: 'plot-b' } } } : {}),
});

const storeWith = (elements: Element[]) => {
  const store = createGeometryStore({ defaultDefaultsPath: null, schemaPort: canonicalGeometrySchemaPort });
  store.setState({ elementsById: Object.fromEntries(elements.map((e) => [e.id, e])), elementIds: elements.map((e) => e.id), defaultsLoading: false } as never);
  return store;
};

it('leaves copies from other plots out of a bulk edit, and says so', () => {
  const elements = [shading('own-1', false), shading('own-2', false), shading('copy', true)];
  const store = storeWith(elements);
  const ids = elements.map((e) => e.id);
  store.setState({ selectedElementIds: ids } as never);
  render(
    <GeometryEditorServicePortsProvider schemaPort={canonicalGeometrySchemaPort} workspaceResourcePort={unavailableGeometryWorkspaceResourcePort}>
      <GeometryStoreProvider store={store}>
        <MultiSelectPanel selectedElementIds={ids} onDelete={() => {}} />
      </GeometryStoreProvider>
    </GeometryEditorServicePortsProvider>,
  );
  expect(screen.getByText('An object from another plot is read-only.')).toBeInTheDocument();
  // Duplicate copies the model's own objects only.
  fireEvent.click(screen.getByRole('button', { name: 'Duplicate' }));
  expect(store.getState().elementIds).toHaveLength(5);
});

it('counts in All what each acts on: Duplicate the model\'s own objects, Delete also a copy, whose plot it leaves out', () => {
  const wall = { id: 'wall', name: 'Wall', type: 'BuildingElementOpaque', zoneId: 'z1', height: 2.5, width: 4, pitch: 90, base_height: 0,
    coordinates: [{ x: 0, y: 0, z: 0 }, { x: 4, y: 0, z: 0 }] } as unknown as Element;
  const store = storeWith([wall, shading('own', false), shading('copy', true)]);
  const ids = store.getState().elementIds;
  store.setState({ selectedElementIds: ids } as never);
  render(
    <GeometryEditorServicePortsProvider schemaPort={canonicalGeometrySchemaPort} workspaceResourcePort={unavailableGeometryWorkspaceResourcePort}>
      <GeometryStoreProvider store={store}>
        <MultiSelectPanel selectedElementIds={ids} onDelete={() => {}} />
      </GeometryStoreProvider>
    </GeometryEditorServicePortsProvider>,
  );
  for (const [action, all] of [['Delete', 'All 3'], ['Duplicate', 'All 2']] as const) {
    fireEvent.click(screen.getByRole('button', { name: action }));
    expect(within(screen.getByRole('group', { name: action })).getAllByRole('button').map((choice) => choice.textContent)).toEqual(['Walls 1', all]);
  }
  fireEvent.click(screen.getByRole('button', { name: 'All 2' }));
  expect(store.getState().elementIds).toHaveLength(5);
});

it('deletes an object and leaves out a copy\'s plot in one undo step', () => {
  const store = storeWith([shading('own', false), shading('copy', true)]);
  store.getState().seedHistory('start');
  // The editor's Delete on a selection of the model's own object and a copy.
  const after = vi.fn();
  deleteChosenWithUndo(store, ['own', 'copy'], { first: 'copy', plotOf: (element) => (element ? contextGeneratedSourceStem(element) : null), after });
  expect(after).toHaveBeenCalledOnce();
  expect(store.getState().elementIds).toEqual([]);
  expect(store.getState().developmentLeftOutStems).toEqual(['plot-b']);
  store.getState().undo();
  const state = store.getState();
  expect(state.elementIds.map((id) => state.elementsById[id]!.name).sort()).toEqual(['copy', 'own']);
  expect(store.getState().developmentLeftOutStems).toEqual([]);
});

it('shows a copy\'s name and fields read-only', async () => {
  const copy = { ...shading('copy', true), name: 'Project context - plot-b' };
  const floor = {
    id: 'f1', type: 'BuildingElementGround', name: 'Floor', zoneId: 'z1', floorId: 'ground',
    coordinates: [[0, 0], [8, 0], [8, 6], [0, 6]].map(([x, y]) => ({ x, y, z: 0 })),
  } as unknown as Element;
  const store = storeWith([copy, floor]);
  store.setState({ zones: [{ id: 'z1', name: 'Zone 1', floorArea: 48, height: 2.5 }], floors: [{ id: 'ground', name: 'Ground', zIndex: 0 }] } as never);
  render(
    <GeometryEditorServicePortsProvider schemaPort={canonicalGeometrySchemaPort} workspaceResourcePort={unavailableGeometryWorkspaceResourcePort}>
      <GeometryStoreProvider store={store}>
        <ElementCreator selection={{ type: 'global', id: 'copy' } as never} setSelection={vi.fn()} useCard={false}
          inspectorContributions={emptyGeometryInspectorContributions} />
      </GeometryStoreProvider>
    </GeometryEditorServicePortsProvider>,
  );
  await waitFor(() => expect(screen.getByDisplayValue('Project context - plot-b')).toHaveAttribute('readonly'));
  // The line on show; the Duplicate button's hint gives the same words.
  expect(screen.getByText('From plot-b. Change it there.', { ignore: 'script, style, .tooltip-sr-only' })).toBeInTheDocument();
  for (const fieldset of document.querySelectorAll('fieldset.element-editor-fieldset')) expect(fieldset).toBeDisabled();
  expect(document.querySelectorAll('fieldset.element-editor-fieldset').length).toBeGreaterThan(0);
});

it('says which objects a joined External shading object was made of, under its header', async () => {
  const joined: ContextShading = {
    id: 'joined', name: 'Building 3', type: 'ContextShading', shading_type: 'obstacle', start_angle: 324, end_angle: 36, distance: 20.3, height: 8.1,
    parent_element: 'DefaultCentre', coordinates: [], extra_json: { _joined_from: ['Building 3', 'Building 4'] },
  };
  const store = storeWith([joined]);
  render(
    <GeometryEditorServicePortsProvider schemaPort={canonicalGeometrySchemaPort} workspaceResourcePort={unavailableGeometryWorkspaceResourcePort}>
      <GeometryStoreProvider store={store}>
        <ElementCreator selection={{ type: 'global', id: 'joined' } as never} setSelection={vi.fn()} useCard={false}
          inspectorContributions={emptyGeometryInspectorContributions} />
      </GeometryStoreProvider>
    </GeometryEditorServicePortsProvider>,
  );
  await waitFor(() => expect(screen.getByText('Joined from Building 3 and Building 4')).toBeInTheDocument());
});

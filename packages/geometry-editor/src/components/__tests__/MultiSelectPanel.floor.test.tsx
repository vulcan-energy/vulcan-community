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

// A park home's ground floors are park home floors on an existing building: no type is asked of them.
it('asks no floor type of a park home\'s ground floors on an existing building', () => {
  const show = (buildType: string) => {
    const store = createGeometryStore({ defaultDefaultsPath: null });
    const zoneId = store.getState().createPlaceholderZone();
    const ground = (name: string, x: number) => ({ type: 'BuildingElementGround', name, zoneId, floor_type: 'Slab_no_edge_insulation',
      coordinates: [{ x, y: 0, z: 0 }, { x: x + 4, y: 0, z: 0 }, { x: x + 4, y: 4, z: 0 }, { x, y: 4, z: 0 }] });
    store.getState().addElements([ground('Floor', 0), ground('Floor 2', 4)] as never);
    store.setState({ complianceSettings: { ...store.getState().complianceSettings, build_type: buildType }, defaultsLoading: false } as never);
    const ids = store.getState().elementIds;
    return render(
      <GeometryEditorServicePortsProvider schemaPort={{ ...canonicalGeometrySchemaPort, targetRules: () => ({ constructionBands: true }) as never }}
        workspaceResourcePort={unavailableGeometryWorkspaceResourcePort}>
        <GeometryStoreProvider store={store}>
          <MultiSelectPanel selectedElementIds={ids} onDelete={() => {}} />
        </GeometryStoreProvider>
      </GeometryEditorServicePortsProvider>,
    );
  };
  const house = show('house');
  expect(house.queryByText('Floor type')).not.toBeNull();
  house.unmount();
  expect(show('park home').queryByText('Floor type')).toBeNull();
});

// Select all takes every floor: the panel says the selection spans floors, and the Floor row says Mixed and
// is off, so one pick cannot stack the storeys. Elements on one floor still move to another.
it('keeps a selection on several floors where it is, and moves one floor\'s elements', async () => {
  const store = createGeometryStore({ defaultDefaultsPath: null });
  const zoneId = store.getState().createPlaceholderZone();
  const wall = (name: string, x: number, z: number) => ({ type: 'BuildingElementOpaque', name, zoneId, height: 2.5, width: 4, area: 10,
    pitch: 90, base_height: 0, parent_element: null, coordinates: [{ x, y: 0, z }, { x: x + 4, y: 0, z }] });
  store.getState().addElements([wall('Wall (S)', 0, 0), wall('Wall (S2)', 4, 0), wall('Wall (S3)', 0, 1), wall('Wall (S4)', 4, 1)] as never);
  store.getState().setCurrentFloorZ(0);
  store.getState().selectAllElements();
  store.setState({ defaultsLoading: false } as never);
  const show = (ids: string[]) => render(
    <GeometryEditorServicePortsProvider schemaPort={canonicalGeometrySchemaPort} workspaceResourcePort={unavailableGeometryWorkspaceResourcePort}>
      <GeometryStoreProvider store={store}>
        <MultiSelectPanel selectedElementIds={ids} onDelete={() => {}} />
      </GeometryStoreProvider>
    </GeometryEditorServicePortsProvider>,
  );
  const floorRow = () => screen.getAllByRole('combobox').find((select) => select.textContent?.includes('F1: Ground'))! as HTMLSelectElement;
  const all = show(store.getState().selectedElementIds);
  expect(screen.getByText('Changes apply to both floors.')).not.toBeNull();
  expect(screen.getByText('Select elements on one floor to move them to another floor.')).not.toBeNull();
  expect(floorRow().value).toBe('');
  expect(floorRow().textContent).toContain('2 values');
  expect(floorRow().disabled).toBe(true);
  all.unmount();

  const upper = store.getState().elementIds.slice(2);
  store.getState().setSelectedElementIds(upper);
  show(upper);
  expect(floorRow().disabled).toBe(false);
  await userEvent.setup().selectOptions(floorRow(), 'F1: Ground');
  expect(upper.map((id) => store.getState().elementsById[id]!.coordinates.every((point) => point.z === 0))).toEqual([true, true]);
});

// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { fireEvent, render, screen, within } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { GeometryEditorServicePortsProvider } from '../../../../geometry-editor-host/src/editorServicePorts';
import { unavailableGeometryWorkspaceResourcePort } from '../../../../geometry-editor-host/src/workspaceResourcePort';
import { emptyGeometryInspectorContributions } from '../../../../geometry-editor-host/src/inspectorContributions';
import { canonicalGeometrySchemaPort } from '../../lib/geometrySchemaPort';
import { ElementCreator } from '../ElementCreator';
import type { Element } from '../../geometry/types';
import { createGeometryStore, GeometryStoreProvider } from '../../stores/geometryStore';
import { resolveFieldLabelContent } from '../../lib/schemaDescriptionOverrides';

const renderEditor = (store: ReturnType<typeof createGeometryStore>, id: string) => render(
  <GeometryEditorServicePortsProvider schemaPort={canonicalGeometrySchemaPort} workspaceResourcePort={unavailableGeometryWorkspaceResourcePort}>
    <GeometryStoreProvider store={store}>
      <ElementCreator selection={{ type: 'element', id } as never} setSelection={vi.fn()} useCard={false}
        workspaceResourcePort={unavailableGeometryWorkspaceResourcePort} inspectorContributions={emptyGeometryInspectorContributions} />
    </GeometryStoreProvider>
  </GeometryEditorServicePortsProvider>,
);
const baseField = () => screen.getByLabelText(resolveFieldLabelContent('base_height'), { selector: 'input' }) as HTMLInputElement;

// A door's Base, like a window's sill, is its height on its wall: the same on every floor.
it('shows and takes an upstairs door\'s base above its wall\'s foot, and stores it above the ground', () => {
  const wall = {
    id: 'w', type: 'BuildingElementOpaque', name: 'Wall (S) 1', zoneId: 'z', height: 2.5, width: 4, area: 10, pitch: 90,
    base_height: 2.5, coordinates: [{ x: 0, y: 0, z: 1 }, { x: 4, y: 0, z: 1 }],
  } as unknown as Element;
  const door = {
    id: 'd', type: 'BuildingElementOpaque', name: 'Door 1', zoneId: 'z', height: 2, width: 1, area: 2, pitch: 90,
    base_height: 2.5, is_external_door: true, parent_element: 'Wall (S) 1', coordinates: [{ x: 1, y: 0, z: 1 }, { x: 2, y: 0, z: 1 }],
  } as unknown as Element;
  const store = createGeometryStore({ defaultDefaultsPath: null, schemaPort: canonicalGeometrySchemaPort });
  store.setState({ elementsById: { w: wall, d: door }, elementIds: ['w', 'd'], defaultsLoading: false } as never);
  renderEditor(store, 'd');
  const base = baseField();
  expect(base.value).toBe('0');
  fireEvent.change(base, { target: { value: '0.15' } });
  fireEvent.blur(base);
  expect((store.getState().elementsById.d as { base_height?: number }).base_height).toBe(2.65);
});

// A wall's own base never sets the floor base it is offered back: a lone first-floor wall saved at
// 0 is offered the top of the wall below it, not its own 0.
it('offers a lone upstairs wall the top of the wall below, not its own base', () => {
  const store = createGeometryStore({ defaultDefaultsPath: null, schemaPort: canonicalGeometrySchemaPort });
  store.getState().addZone({ name: 'Zone', floorArea: 16, height: 5, volume: 80 });
  const zoneId = store.getState().zones[0]!.id;
  const wall = (name: string, z: number) => ({ type: 'BuildingElementOpaque', name, zoneId, height: 2.5, width: 4, area: 10,
    pitch: 90, base_height: 0, parent_element: null, coordinates: [{ x: 0, y: 0, z }, { x: 4, y: 0, z }] });
  store.getState().addElements([wall('Down', 0), wall('Up', 1)] as never);
  store.setState({ defaultsLoading: false } as never);
  const up = Object.values(store.getState().elementsById).find((el) => el.name === 'Up')!;
  renderEditor(store, up.id);
  expect(baseField().placeholder).toBe('2.5');
  // Its warning carries the one Use; the field shows no second chip.
  expect(screen.getByRole('button', { name: 'Use 2.5 m' })).toBeTruthy();
  expect(screen.queryByRole('button', { name: /use the wall below/i })).toBeNull();
});

// A door's kind comes from its wall: a door in a wall to an unheated space is a party or sheltered
// door, and "No" would leave a wall inside a wall that no target takes. It reads as text.
it.each([
  ['BuildingElementAdjacentUnconditionedSpace_Simple', 'Party or sheltered door'],
  ['BuildingElementOpaque', 'External door'],
])('reads a door in a %s as %s, with no Yes/No', (hostType, kind) => {
  const wall = {
    id: 'w', type: hostType, name: 'Wall (W)', zoneId: 'z', height: 2.5, width: 4, area: 10, pitch: 90,
    base_height: 0, coordinates: [{ x: 0, y: 0, z: 0 }, { x: 4, y: 0, z: 0 }],
  } as unknown as Element;
  const door = {
    id: 'd', type: 'BuildingElementOpaque', name: 'Door 1', zoneId: 'z', height: 2, width: 1, area: 2, pitch: 90,
    base_height: 0, is_external_door: true, parent_element: 'Wall (W)', coordinates: [{ x: 1, y: 0, z: 0 }, { x: 2, y: 0, z: 0 }],
  } as unknown as Element;
  const store = createGeometryStore({ defaultDefaultsPath: null, schemaPort: canonicalGeometrySchemaPort });
  store.setState({ elementsById: { w: wall, d: door }, elementIds: ['w', 'd'], defaultsLoading: false } as never);
  renderEditor(store, 'd');
  expect(screen.queryByRole('group', { name: 'Door' })).toBeNull();
  expect(screen.getByRole('status', { name: 'Door' })).toHaveTextContent(kind);
});

// A door saved as "not a door" in its wall keeps the Yes/No: Yes makes it the door again.
it('offers Yes on a wall saved inside another wall', () => {
  const wall = {
    id: 'w', type: 'BuildingElementAdjacentUnconditionedSpace_Simple', name: 'Wall (W)', zoneId: 'z', height: 2.5, width: 4, area: 10, pitch: 90,
    base_height: 0, coordinates: [{ x: 0, y: 0, z: 0 }, { x: 4, y: 0, z: 0 }],
  } as unknown as Element;
  const door = {
    id: 'd', type: 'BuildingElementOpaque', name: 'Unheated Wall (W)', zoneId: 'z', height: 2, width: 1, area: 2, pitch: 90,
    base_height: 0, is_external_door: false, parent_element: 'Wall (W)', coordinates: [{ x: 1, y: 0, z: 0 }, { x: 2, y: 0, z: 0 }],
  } as unknown as Element;
  const store = createGeometryStore({ defaultDefaultsPath: null, schemaPort: canonicalGeometrySchemaPort });
  store.setState({ elementsById: { w: wall, d: door }, elementIds: ['w', 'd'], defaultsLoading: false } as never);
  renderEditor(store, 'd');
  fireEvent.click(within(screen.getByRole('group', { name: 'Door' })).getByRole('button', { name: 'Yes' }));
  expect((store.getState().elementsById.d as { is_external_door?: boolean }).is_external_door).toBe(true);
});

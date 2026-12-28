// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import coreSchema from '../../../../../data/schemas/core-input.schema.json';
import fhsSchema from '../../../../../data/schemas/input_fhs.schema.json';
import { GeometryEditorServicePortsProvider } from '../../../../geometry-editor-host/src/editorServicePorts';
import { unavailableGeometryWorkspaceResourcePort } from '../../../../geometry-editor-host/src/workspaceResourcePort';
import { canonicalGeometrySchemaPort, configureGeometrySchemaAssetSource, resetGeometrySchemaAssetsForTests } from '../../lib/geometrySchemaPort';
import { createGeometryStore, GeometryStoreProvider } from '../../stores/geometryStore';
import { ElementCreator } from '../ElementCreator';
import { registerFakeFabricPresets } from '../../lib/__tests__/fakeFabricPresets';

registerFakeFabricPresets();
beforeAll(async () => {
  configureGeometrySchemaAssetSource({ loadText: async (mode) => JSON.stringify(mode === 'fhs' ? fhsSchema : coreSchema) });
  await Promise.all([canonicalGeometrySchemaPort.preload('core'), canonicalGeometrySchemaPort.preload('fhs')]);
});
afterAll(() => resetGeometrySchemaAssetsForTests());
afterEach(cleanup);

type XY = [number, number];
const wall = (name: string, a: XY, b: XY, z: number, base: number | undefined, height: number) => ({
  type: 'BuildingElementOpaque', name, pitch: 90, height, width: Math.hypot(b[0] - a[0], b[1] - a[1]), area: 1, parent_element: null,
  ...(base === undefined ? {} : { base_height: base }), coordinates: [{ x: a[0], y: a[1], z }, { x: b[0], y: b[1], z }],
});
// A two-storey house with 2.7 m storeys; beside it a lower two-storey extension with 2.4 m storeys.
// As the converter takes it, no outside wall stands where the two meet.
const house = (z: number) => [
  wall(`H${z} south`, [0, 0], [6, 0], z, 2.7 * z, 2.7), wall(`H${z} east`, [6, 4], [6, 6], z, 2.7 * z, 2.7),
  wall(`H${z} north`, [6, 6], [0, 6], z, 2.7 * z, 2.7), wall(`H${z} west`, [0, 6], [0, 0], z, 2.7 * z, 2.7),
];
const extension = (z: number) => [
  wall(`X${z} south`, [6, 0], [10, 0], z, 2.4 * z, 2.4), wall(`X${z} east`, [10, 0], [10, 4], z, 2.4 * z, 2.4),
  wall(`X${z} north`, [10, 4], [6, 4], z, 2.4 * z, 2.4),
];

function open(extra: Array<Record<string, unknown>>, name: string) {
  const store = createGeometryStore({ defaultDefaultsPath: null, schemaPort: canonicalGeometrySchemaPort });
  store.getState().addZone({ name: 'Dwelling', floorArea: 52, height: 8.1, volume: 400 });
  const zoneId = store.getState().zones[0]!.id;
  store.getState().addElements([...house(0), ...house(1), ...extension(0), ...extension(1), ...extra].map((e) => ({ ...e, zoneId })) as never);
  const id = Object.values(store.getState().elementsById).find((e) => e.name === name)!.id;
  store.setState({ defaultsLoading: false } as never);
  render(
    <GeometryEditorServicePortsProvider schemaPort={canonicalGeometrySchemaPort} workspaceResourcePort={unavailableGeometryWorkspaceResourcePort}>
      <GeometryStoreProvider store={store}>
        <ElementCreator selection={{ type: 'element', id } as never} setSelection={vi.fn()} useCard={false} />
      </GeometryStoreProvider>
    </GeometryEditorServicePortsProvider>,
  );
  return { store, base: () => (store.getState().elementsById[id] as { base_height?: number }).base_height };
}

describe('a wall on the wall below it', () => {
  it('a new F1 wall over the extension stands on the wall below, with the source tag', () => {
    const { base } = open([wall('New', [6, 0], [10, 0], 1, undefined, 2.4)], 'New');
    expect(base()).toBe(2.4);
    expect(screen.getByText('from the wall below')).toBeTruthy();
  });

  it('a wall typed off the wall below warns, and Use sets the top of the wall below', async () => {
    const { store, base } = open([], 'X1 east');
    expect(screen.queryByText(/The top of the wall below/)).toBeNull();
    act(() => store.getState().updateElement(Object.values(store.getState().elementsById).find((e) => e.name === 'X1 east')!.id, { base_height: 2.2 } as never));
    expect(await screen.findByText(/The top of the wall below is at 2\.4 m\. Set the base of this wall to 2\.4 m\./)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Use 2.4 m' }));
    expect(base()).toBe(2.4);
    expect(screen.queryByText(/The top of the wall below/)).toBeNull();
  });
});

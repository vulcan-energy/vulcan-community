// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { fireEvent, render, waitFor } from '@testing-library/react';
import { afterAll, beforeAll, expect, it } from 'vitest';
import coreSchema from '../../../../../data/schemas/core-input.schema.json';
import fhsSchema from '../../../../../data/schemas/input_fhs.schema.json';
import { GeometryEditorServicePortsProvider } from '../../../../geometry-editor-host/src/editorServicePorts';
import { unavailableGeometryWorkspaceResourcePort } from '../../../../geometry-editor-host/src/workspaceResourcePort';
import { canonicalGeometrySchemaPort, configureGeometrySchemaAssetSource, resetGeometrySchemaAssetsForTests } from '../../lib/geometrySchemaPort';
import { drawHemieBundle, getHemieBundle, getHostSplit } from '../../lib/hemieBundles';
import { getElementCanvasFloorZValue } from '../../lib/elementCanvasFloor';
import { ElementCreator } from '../ElementCreator';
import { createGeometryStore, GeometryStoreProvider } from '../../stores/geometryStore';

beforeAll(async () => {
  configureGeometrySchemaAssetSource({ loadText: async (mode) => JSON.stringify(mode === 'fhs' ? fhsSchema : coreSchema) });
  await Promise.all([canonicalGeometrySchemaPort.preload('core'), canonicalGeometrySchemaPort.preload('fhs')]);
});
afterAll(() => resetGeometrySchemaAssetsForTests());

it("the element panel's floor moves a bay's host wall with the whole bay", async () => {
  const store = createGeometryStore({ defaultDefaultsPath: null, schemaPort: canonicalGeometrySchemaPort });
  store.getState().addZone({ name: 'Dwelling', floorArea: 36, height: 2.8, volume: 100.8 });
  const zoneId = store.getState().zones[0]!.id;
  const wall = (name: string, a: { x: number; y: number }, b: { x: number; y: number }, orientation360: number) => ({
    name, type: 'BuildingElementOpaque', zoneId, parent_element: null, coordinates: [{ ...a, z: 0 }, { ...b, z: 0 }],
    width: 6, height: 2.8, area: 16.8, pitch: 90, orientation360, base_height: 0,
  });
  store.getState().addElements([wall('Wall (S)', { x: 0, y: 0 }, { x: 6, y: 0 }, 180), wall('Wall (N)', { x: 6, y: 6 }, { x: 0, y: 6 }, 0)] as never);
  const host = Object.values(store.getState().elementsById).find((e) => e.name === 'Wall (S)')!;
  const placed = drawHemieBundle(store.getState(), 'bay', host as never, { centre: 3, openingWidth: 2, depth: 0.6 });
  if ('problem' in placed) throw new Error(placed.problem);
  store.getState().ensureFloorForZ(1);
  store.setState({ defaultsLoading: false } as never);
  const { container } = render(
    <GeometryEditorServicePortsProvider schemaPort={canonicalGeometrySchemaPort} workspaceResourcePort={unavailableGeometryWorkspaceResourcePort}>
      <GeometryStoreProvider store={store}>
        <ElementCreator selection={{ type: 'element', id: host.id } as never} setSelection={() => {}} useCard={false} />
      </GeometryStoreProvider>
    </GeometryEditorServicePortsProvider>,
  );
  const floor = await waitFor(() => {
    const select = container.querySelector('.element-editor-meta-control--floor select');
    if (!select) throw new Error('no floor control');
    return select as HTMLSelectElement;
  });
  fireEvent.change(floor, { target: { value: '1' } });
  const left = Object.values(store.getState().elementsById)
    .flatMap((e) => ((getHemieBundle(e) || getHostSplit(e)) && getElementCanvasFloorZValue(e, store.getState().floors) !== 1 ? [e.name] : []));
  expect(left).toEqual([]);
});

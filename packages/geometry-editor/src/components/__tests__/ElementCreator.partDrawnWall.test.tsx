// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { render, screen } from '@testing-library/react';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import coreSchema from '../../../../../data/schemas/core-input.schema.json';
import fhsSchema from '../../../../../data/schemas/input_fhs.schema.json';
import { GeometryEditorServicePortsProvider } from '../../../../geometry-editor-host/src/editorServicePorts';
import { unavailableGeometryWorkspaceResourcePort } from '../../../../geometry-editor-host/src/workspaceResourcePort';
import { canonicalGeometrySchemaPort, configureGeometrySchemaAssetSource, resetGeometrySchemaAssetsForTests } from '../../lib/geometrySchemaPort';
import { bayWindowsAtPlacement, drawHemieBundle, getHemieBundle, getHemieBundleMembers, PART_DRAWN_SOURCE } from '../../lib/hemieBundles';
import { buildGeometry3DEditHandleModel } from '../../lib/geometry3dEditHandles';
import type { BuildingElementOpaque } from '../../geometry/types';
import { createGeometryStore, GeometryStoreProvider } from '../../stores/geometryStore';
import { ElementCreator } from '../ElementCreator';

beforeAll(async () => {
  configureGeometrySchemaAssetSource({ loadText: async (mode) => JSON.stringify(mode === 'fhs' ? fhsSchema : coreSchema) });
  await Promise.all([canonicalGeometrySchemaPort.preload('core'), canonicalGeometrySchemaPort.preload('fhs')]);
});
afterAll(() => resetGeometrySchemaAssetsForTests());

/** A bay's side wall open in its own editor, on FHS or on an existing building. */
function sideWall(existing: boolean) {
  const port = existing ? { ...canonicalGeometrySchemaPort, targetRules: () => ({ constructionBands: true }) } : canonicalGeometrySchemaPort;
  const store = createGeometryStore({ defaultDefaultsPath: null, schemaPort: port });
  store.getState().addZone({ name: 'Dwelling', floorArea: 36, height: 2.8, volume: 100.8 });
  store.getState().addElements([{
    name: 'Wall (S)', type: 'BuildingElementOpaque', zoneId: store.getState().zones[0]!.id, parent_element: null,
    coordinates: [{ x: 0, y: 0, z: 0 }, { x: 6, y: 0, z: 0 }], width: 6, height: 2.4, area: 14.4, pitch: 90, orientation360: 180, base_height: 0,
  }] as never);
  const wall = Object.values(store.getState().elementsById)[0] as BuildingElementOpaque;
  const done = drawHemieBundle(store.getState(), 'bay', wall, { centre: 3, openingWidth: 2.4, depth: 0.6, frontWidth: 1.2, ...bayWindowsAtPlacement('canted') });
  if ('problem' in done) throw new Error(done.problem);
  const all = Object.values(store.getState().elementsById);
  const left = getHemieBundleMembers(all, getHemieBundle(store.getState().elementsById[done.anchorId])!.bundle_id)
    .find((m) => getHemieBundle(m)!.role === 'left-wall')!;
  store.setState({ defaultsLoading: false } as never);
  render(
    <GeometryEditorServicePortsProvider schemaPort={port} workspaceResourcePort={unavailableGeometryWorkspaceResourcePort}>
      <GeometryStoreProvider store={store}>
        <ElementCreator selection={{ type: 'element', id: left.id } as never} setSelection={() => {}} useCard={false} />
      </GeometryStoreProvider>
    </GeometryEditorServicePortsProvider>,
  );
  return { store, left };
}

describe('a bay or conservatory wall is drawn by its part', () => {
  it.each([['on FHS', false], ['on an existing building', true]])('shows its width, height, base, pitch and facing as text %s', (_, existing) => {
    const { store, left } = sideWall(existing);
    // Each shape field names its source, and none takes typing.
    expect(screen.getAllByText(PART_DRAWN_SOURCE).length).toBeGreaterThanOrEqual(5);
    for (const label of ['Width', 'Height', 'Pitch', 'Orientation']) {
      expect(screen.queryByRole('spinbutton', { name: label })).toBeNull();
      expect(screen.queryByRole('textbox', { name: label })).toBeNull();
    }
    expect(screen.queryByRole('spinbutton', { name: /base height/i })).toBeNull();
    expect(screen.queryByRole('textbox', { name: /base height/i })).toBeNull();
    // No handle in the 3D view moves it alone.
    expect(buildGeometry3DEditHandleModel(store.getState().elementsById[left.id], [], store.getState().elementsById)).toBeNull();
  });
});

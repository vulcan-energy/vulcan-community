// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { act, fireEvent, render, screen } from '@testing-library/react';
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
import { drawRoofPart, roofParameters, type RoofParameters } from '../../lib/roofPart';
import type { Element } from '../../geometry/types';
import { registerFakeFabricPresets } from '../../lib/__tests__/fakeFabricPresets';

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

describe.each([['on FHS', false], ['on an existing building', true]])('the construction of a roof\'s gable %s', (_, existing) => {
  registerFakeFabricPresets();
  it('names the wall it comes from, then one control back to that wall once the gable has its own', () => {
    const port = existing ? { ...canonicalGeometrySchemaPort, targetRules: () => ({ constructionBands: true }) } : canonicalGeometrySchemaPort;
    const store = createGeometryStore({ defaultDefaultsPath: null, schemaPort: port });
    store.getState().addZone({ name: 'Dwelling', floorArea: 40, height: 2.5, volume: 100 });
    const zoneId = store.getState().zones[0]!.id;
    const line = (name: string, a: [number, number], b: [number, number]) => ({
      name, type: 'BuildingElementOpaque', zoneId, parent_element: null, coordinates: [{ x: a[0], y: a[1], z: 0 }, { x: b[0], y: b[1], z: 0 }],
      width: Math.hypot(b[0] - a[0], b[1] - a[1]), height: 2.5, area: 1, pitch: 90, orientation360: 0, base_height: 0, extra_json: { u_value: 0.5 },
    });
    store.getState().addElements([line('Front', [0, 0], [8, 0]), line('East', [8, 0], [8, 5]), line('Rear', [8, 5], [0, 5]), line('West', [0, 5], [0, 0])] as never);
    const placed = drawRoofPart(store.getState(), { level: 0, at: { x: 4, y: 2.5 }, use: 'room', edges: { East: 'gable', West: 'gable' }, maxCeilingHeight: 2.1, kneeWallHeight: 1.1 } as RoofParameters);
    if ('problem' in placed) throw new Error(placed.problem);
    const find = (is: (e: Element) => boolean): Element => Object.values(store.getState().elementsById).find(is)!;
    const gable = () => find((e) => getHemieBundle(e)?.role === 'gable:East');
    const east = find((e) => e.name === 'East');
    store.setState({ defaultsLoading: false } as never);
    const chosen: unknown[] = [];
    render(
      <GeometryEditorServicePortsProvider schemaPort={port} workspaceResourcePort={unavailableGeometryWorkspaceResourcePort}>
        <GeometryStoreProvider store={store}>
          <ElementCreator selection={{ type: 'element', id: gable().id } as never} setSelection={(next) => chosen.push(next)} useCard={false} />
        </GeometryStoreProvider>
      </GeometryEditorServicePortsProvider>,
    );
    const back = () => screen.queryByRole('button', { name: 'Thermal values: use the construction of East' });
    expect(back()).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'East' }));
    expect(chosen).toEqual([{ type: 'element', id: east.id }]);
    act(() => store.getState().updateElement(gable().id, { extra_json: { ...gable().extra_json, u_value: 0.2 } } as never));
    expect(screen.queryByRole('button', { name: 'East' })).toBeNull();
    fireEvent.click(back()!);
    expect([gable().extra_json!.u_value, back()]).toEqual([0.5, null]);
    act(() => store.getState().undo());
    expect(gable().extra_json!.u_value).toBe(0.2);
    expect(back()).toBeTruthy();
  });
});

describe('a roof part\'s knee wall', () => {
  // The converter's floor zone: fitting a room in the roof keeps the ceiling height below it.
  registerFakeFabricPresets();
  it('keeps a height typed on the wall through a refit of its roof, until Use the knee wall height', () => {
    const store = createGeometryStore({ defaultDefaultsPath: null, schemaPort: canonicalGeometrySchemaPort });
    const line = (name: string, a: [number, number], b: [number, number]) => ({
      name, type: 'BuildingElementOpaque', zoneId: 'z', parent_element: null, coordinates: [{ x: a[0], y: a[1], z: 0 }, { x: b[0], y: b[1], z: 0 }],
      width: Math.hypot(b[0] - a[0], b[1] - a[1]), height: 2.5, area: 1, pitch: 90, orientation360: 0, base_height: 0,
    });
    store.getState().addElements([line('Front', [0, 0], [8, 0]), line('East', [8, 0], [8, 5]), line('Rear', [8, 5], [0, 5]), line('West', [0, 5], [0, 0])] as never);
    const placed = drawRoofPart(store.getState(), { level: 0, at: { x: 4, y: 2.5 }, use: 'room', edges: { East: 'gable', West: 'gable' }, maxCeilingHeight: 2.1, kneeWallHeight: 1.1 } as RoofParameters);
    if ('problem' in placed) throw new Error(placed.problem);
    const knee = (): Element => Object.values(store.getState().elementsById).find((e) => getHemieBundle(e)?.role === 'knee:Front')!;
    store.setState({ defaultsLoading: false } as never);
    render(
      <GeometryEditorServicePortsProvider schemaPort={canonicalGeometrySchemaPort} workspaceResourcePort={unavailableGeometryWorkspaceResourcePort}>
        <GeometryStoreProvider store={store}>
          <ElementCreator selection={{ type: 'element', id: knee().id } as never} setSelection={() => {}} useCard={false} />
        </GeometryStoreProvider>
      </GeometryEditorServicePortsProvider>,
    );
    // A drawn knee wall (no typed height) has no control to go back: it has the part's height.
    expect(screen.queryByRole('button', { name: /use the knee wall height/ })).toBeNull();
    const height = screen.getByLabelText('Height', { selector: 'input' });
    fireEvent.change(height, { target: { value: '1.4' } });
    fireEvent.blur(height);
    expect((knee() as { _heightUserOverride?: boolean })._heightUserOverride).toBe(true);
    const anchor = store.getState().elementsById[placed.anchorId];
    const refit = drawRoofPart(store.getState(), roofParameters(anchor)!, anchor);
    if ('problem' in refit) throw new Error(refit.problem);
    expect((knee() as { height?: number }).height).toBe(1.4);
    // "Use the knee wall height" undoes it: the marker goes, and the wall is drawn again at the part's Knee wall height.
    fireEvent.click(screen.getByRole('button', { name: 'Height: use the knee wall height, 1.1 m' }));
    expect([(knee() as { height?: number }).height, (knee() as { _heightUserOverride?: boolean })._heightUserOverride]).toEqual([1.1, false]);
    expect(screen.queryByRole('button', { name: /use the knee wall height/ })).toBeNull();
  });
});

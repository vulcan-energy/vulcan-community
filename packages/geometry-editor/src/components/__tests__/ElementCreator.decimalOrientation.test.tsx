// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import coreSchema from '../../../../../data/schemas/core-input.schema.json';
import fhsSchema from '../../../../../data/schemas/input_fhs.schema.json';
import { GeometryEditorServicePortsProvider } from '../../../../geometry-editor-host/src/editorServicePorts';
import { unavailableGeometryWorkspaceResourcePort } from '../../../../geometry-editor-host/src/workspaceResourcePort';
import { canonicalGeometrySchemaPort, configureGeometrySchemaAssetSource, resetGeometrySchemaAssetsForTests } from '../../lib/geometrySchemaPort';
import type { Element } from '../../geometry/types';
import { createGeometryStore, GeometryStoreProvider } from '../../stores/geometryStore';
import { ElementCreator } from '../ElementCreator';

beforeAll(async () => {
  configureGeometrySchemaAssetSource({ loadText: async (mode) => JSON.stringify(mode === 'fhs' ? fhsSchema : coreSchema) });
  await Promise.all([canonicalGeometrySchemaPort.preload('core'), canonicalGeometrySchemaPort.preload('fhs')]);
});
afterAll(() => resetGeometrySchemaAssetsForTests());

function show(store: ReturnType<typeof createGeometryStore>, id: string, selectionType: 'element' | 'global' = 'element') {
  store.setState({ defaultsLoading: false } as never);
  render(
    <GeometryEditorServicePortsProvider schemaPort={canonicalGeometrySchemaPort} workspaceResourcePort={unavailableGeometryWorkspaceResourcePort}>
      <GeometryStoreProvider store={store}>
        <ElementCreator selection={{ type: selectionType, id } as never} setSelection={vi.fn()} useCard={false} />
      </GeometryStoreProvider>
    </GeometryEditorServicePortsProvider>,
  );
}

const field = () => screen.getByLabelText('Orientation', { selector: 'input' }) as HTMLInputElement;
const type = (value: string) => { fireEvent.change(field(), { target: { value } }); fireEvent.blur(field()); };

/** One element open in its editor, as the store keeps it after the add (decimal bearings kept to 2 dp). */
function open(element: Record<string, unknown>, selectionType: 'element' | 'global' = 'element') {
  const store = createGeometryStore({ defaultDefaultsPath: null, schemaPort: canonicalGeometrySchemaPort });
  store.getState().addZone({ name: 'Dwelling', floorArea: 36, height: 2.8, volume: 100.8 });
  store.getState().addElements([{ zoneId: store.getState().zones[0]!.id, parent_element: null, ...element }] as never);
  const added = Object.values(store.getState().elementsById)[0] as Element;
  store.setState({ defaultsLoading: false } as never);
  render(
    <GeometryEditorServicePortsProvider schemaPort={canonicalGeometrySchemaPort} workspaceResourcePort={unavailableGeometryWorkspaceResourcePort}>
      <GeometryStoreProvider store={store}>
        <ElementCreator selection={{ type: selectionType, id: added.id } as never} setSelection={vi.fn()} useCard={false} />
      </GeometryStoreProvider>
    </GeometryEditorServicePortsProvider>,
  );
  return { store, id: added.id };
}

it('shows a drawn wall\'s bearing to 2 decimals, and leaving the field unchanged does not turn the wall', () => {
  // A wall drawn a little off east-west: its bearing is not a whole degree.
  const { store, id } = open({
    name: 'Wall', type: 'BuildingElementOpaque', coordinates: [{ x: 0, y: 0, z: 0 }, { x: 4, y: 0.044, z: 0 }],
    width: 4, height: 2.4, area: 9.6, pitch: 90, base_height: 0,
  });
  const before = store.getState().elementsById[id]!;
  const field = screen.getByLabelText('Orientation', { selector: 'input' }) as HTMLInputElement;
  // atan(0.044 / 4) is 0.63° off due west-east.
  expect(field.value).toBe('179.37');
  fireEvent.blur(field);
  expect(store.getState().elementsById[id]!.coordinates).toEqual(before.coordinates);
  // A typed bearing still turns it.
  fireEvent.change(field, { target: { value: '200' } });
  fireEvent.blur(field);
  expect(store.getState().elementsById[id]).toMatchObject({ orientation360: expect.closeTo(200, 1) });
});

it('shows a drawn PV array\'s decimal bearing to 2 decimals', () => {
  // A sloped array whose first edge runs a little off east-west.
  open({
    name: 'PV', type: 'OnSiteGeneration', pitch: 35, extra_json: {},
    coordinates: [{ x: 0, y: 0, z: 5 }, { x: 4, y: 0.044, z: 5 }, { x: 4, y: 2.044, z: 6 }, { x: 0, y: 2, z: 6 }],
  }, 'global');
  const value = (screen.getByLabelText('Orientation', { selector: 'input' }) as HTMLInputElement).value;
  expect(value).toMatch(/^\d+\.\d{1,2}$/);
});

// An older editor saved the wall's bearing as a whole degree; with the site turned 30.3° its
// drawing gives 149.7°. Within the drawing's tolerance, HEM gets the saved 150 (the converter keeps it).
const olderSave = `Metadata,,,,,,,,,,,,,
GlobalOrientationOffset,30.3,,,,,,,,,,,,,
VulcanCsvVersion,1,,,,,,,,,,,,,

Zone,,,,,,,,,,,,,
Name,Type,volume,floor_area,height,simplified thermal bridging,livingroom_area,restofdwelling_area
Dwelling,Zone,179.2,64,2.8,FALSE,20,44

Exposed Elements,,,,,,,,,,,,,,
Name,Zone,Type,area,pitch,width,height,orientation360,base_height,is_unheated_pitched_roof,is_external_door,parent_element,coords,extra_json
Front wall,Dwelling,BuildingElementOpaque,22.4,90,8,2.8,150,0,,FALSE,,"0,0,0|8,0,0",
`;

it('shows the bearing HEM gets: an older save\'s whole degree within the drawing\'s tolerance; a typed bearing replaces it', () => {
  const store = createGeometryStore({ defaultDefaultsPath: null, schemaPort: canonicalGeometrySchemaPort });
  store.getState().loadFromCSV(olderSave);
  const id = Object.keys(store.getState().elementsById)[0]!;
  show(store, id);
  expect(field().value).toBe('150');
  type('150.3');
  expect(store.getState().elementsById[id]).toMatchObject({ orientation360: 150.3 });
  expect(field().value).toBe('150.3');
  type('200');
  expect(field().value).toBe('200');
  // Saved and opened again (points kept to 1 mm), it reads 200.
  const reopened = createGeometryStore({ defaultDefaultsPath: null, schemaPort: canonicalGeometrySchemaPort });
  reopened.getState().loadFromCSV(store.getState().generateCSV());
  expect(reopened.getState().elementsById[Object.keys(reopened.getState().elementsById)[0]!]).toMatchObject({ orientation360: 200 });
});

it('leaves a terminal\'s bearing and pitch blank, for validation to ask, when it moves off a host that gives no position', () => {
  const { store, id } = open({
    name: 'Wall', type: 'BuildingElementOpaque', coordinates: [{ x: 0, y: 0, z: 0 }, { x: 4, y: 0, z: 0 }],
    width: 4, height: 2.4, area: 9.6, pitch: 90, base_height: 0,
  });
  const wallName = store.getState().elementsById[id]!.name;
  // Placed on no point yet (a hand-written file): its host gives a bearing but no position.
  const intake = { id: 'intake', zoneId: store.getState().zones[0]!.id, parent_element: null, name: 'Intake',
    type: 'MechanicalVentilationTerminal', terminal_type: 'intake', host_element: wallName, coordinates: [], extra_json: {} };
  store.setState((s) => ({ elementsById: { ...s.elementsById, intake }, elementIds: [...s.elementIds, 'intake'] }) as never);
  const terminal = 'intake';
  cleanup();
  show(store, terminal);
  const host = document.querySelector('select[id$="host_element"]') as HTMLSelectElement;
  fireEvent.change(host, { target: { value: '__manual_external_position__' } });
  const saved = store.getState().elementsById[terminal] as unknown as Record<string, unknown>;
  expect(saved.host_element).toBeNull();
  expect(saved.orientation360).toBeUndefined();
  expect(saved.pitch).toBeUndefined();
});

it('shows no orientation for a flat roof: a surface that faces straight up has none, and the saved value stays', () => {
  const { store, id } = open({
    name: 'Flat Roof', type: 'BuildingElementOpaque', pitch: 0, orientation360: 100, base_height: 2.5, width: 4, height: 3, area: 12,
    coordinates: [{ x: 0, y: 0, z: 1 }, { x: 4, y: 0, z: 1 }, { x: 4, y: 3, z: 1 }, { x: 0, y: 3, z: 1 }],
  });
  expect(screen.queryByLabelText('Orientation', { selector: 'input' })).toBeNull();
  expect(screen.queryByText(/Orientation/)).toBeNull();
  expect(store.getState().elementsById[id]).toMatchObject({ orientation360: 100 });
});

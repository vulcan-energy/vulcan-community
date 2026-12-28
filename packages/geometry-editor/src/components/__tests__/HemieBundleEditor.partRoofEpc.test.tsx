// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { fireEvent, render, screen } from '@testing-library/react';
import { expect, it } from 'vitest';
import { GeometryEditorServicePortsProvider } from '../../../../geometry-editor-host/src/editorServicePorts';
import { unavailableGeometryWorkspaceResourcePort } from '../../../../geometry-editor-host/src/workspaceResourcePort';
import { canonicalGeometrySchemaPort } from '../../lib/geometrySchemaPort';
import { drawHemieBundle, getHemieBundle } from '../../lib/hemieBundles';
import { drawRoofPart, partRoofParameters, roofParameters, type RoofParameters } from '../../lib/roofPart';
import { createGeometryStore, GeometryStoreProvider } from '../../stores/geometryStore';
import { HemieBundleEditor } from '../HemieBundleEditor';

it('on HEM:EPC, the roof editor refuses a bay roof both flat and pitched before it draws it', () => {
  const epcPort = { ...canonicalGeometrySchemaPort, targetRules: () => ({ constructionBands: true }) } as typeof canonicalGeometrySchemaPort;
  const store = createGeometryStore({ defaultDefaultsPath: null, schemaPort: epcPort });
  store.getState().addZone({ name: 'Dwelling', floorArea: 36, height: 2.8, volume: 100.8 });
  store.getState().addElements([{
    name: 'Wall (S)', type: 'BuildingElementOpaque', zoneId: store.getState().zones[0]!.id, parent_element: null,
    coordinates: [{ x: 0, y: 0, z: 0 }, { x: 6, y: 0, z: 0 }], width: 6, height: 2.8, area: 16.8, pitch: 90, orientation360: 180, base_height: 0,
  }] as never);
  const host = Object.values(store.getState().elementsById).find((e) => e.name === 'Wall (S)')!;
  const placed = drawHemieBundle(store.getState(), 'bay', host as never, { centre: 3, openingWidth: 2.4, depth: 0.6, frontWidth: 1.2 } as never, undefined, true);
  if ('problem' in placed) throw new Error(placed.problem);
  const base = partRoofParameters(Object.values(store.getState().elementsById), getHemieBundle(store.getState().elementsById[placed.anchorId])!.bundle_id)!;
  const roof = drawRoofPart(store.getState(), { ...base, mansard: true, breakHeight: 0.3, upperPitch: 20 } as RoofParameters);
  if ('problem' in roof) throw new Error(roof.problem);
  const before = JSON.stringify(store.getState().elementsById);
  const noop = () => {};
  render(
    <GeometryEditorServicePortsProvider schemaPort={epcPort} workspaceResourcePort={unavailableGeometryWorkspaceResourcePort}>
      <GeometryStoreProvider store={store}>
        <HemieBundleEditor anchor={store.getState().elementsById[roof.anchorId]!} markedId="" onEditMembers={noop} onRedrawn={noop} onDone={noop} onDelete={noop} onOpenPart={noop} />
      </GeometryStoreProvider>
    </GeometryEditorServicePortsProvider>,
  );
  const upper = screen.getByLabelText('Upper pitch') as HTMLInputElement;
  fireEvent.focus(upper);
  fireEvent.change(upper, { target: { value: '0' } });
  fireEvent.blur(upper);
  expect(screen.getByRole('alert').textContent).toBe('HEM:EPC takes a bay roof that is all flat or all pitched. Make the upper pitch more than 0°, or choose Flat.');
  // Nothing is drawn: the roof keeps its 20° upper pitch.
  expect(JSON.stringify(store.getState().elementsById)).toBe(before);
  expect(roofParameters(store.getState().elementsById[roof.anchorId]!)!.upperPitch).toBe(20);
});

it('on HEM:EPC, a flat house roof\'s editor points to the Fabric flat roof row, not the pitched roof row', () => {
  const epcPort = { ...canonicalGeometrySchemaPort, targetRules: () => ({ constructionBands: true }) } as typeof canonicalGeometrySchemaPort;
  const store = createGeometryStore({ defaultDefaultsPath: null, schemaPort: epcPort });
  store.getState().addZone({ name: 'Dwelling', floorArea: 30, height: 2.5, volume: 75 });
  const zoneId = store.getState().zones[0]!.id;
  const wall = (name: string, a: [number, number], b: [number, number]) => ({
    name, type: 'BuildingElementOpaque', zoneId, parent_element: null, coordinates: [{ x: a[0], y: a[1], z: 0 }, { x: b[0], y: b[1], z: 0 }],
    width: Math.hypot(b[0] - a[0], b[1] - a[1]), height: 2.5, area: 1, pitch: 90, orientation360: 0, base_height: 0,
  });
  store.getState().addElements([wall('Wall (S)', [0, 0], [5, 0]), wall('Wall (E)', [5, 0], [5, 6]), wall('Wall (N)', [5, 6], [0, 6]), wall('Wall (W)', [0, 6], [0, 0])] as never);
  const roof = drawRoofPart(store.getState(), { level: 0, at: { x: 2.5, y: 3 }, flat: true } as RoofParameters);
  if ('problem' in roof) throw new Error(roof.problem);
  const noop = () => {};
  render(
    <GeometryEditorServicePortsProvider schemaPort={epcPort} workspaceResourcePort={unavailableGeometryWorkspaceResourcePort}>
      <GeometryStoreProvider store={store}>
        <HemieBundleEditor anchor={store.getState().elementsById[roof.anchorId]!} markedId="" onEditMembers={noop} onRedrawn={noop} onDone={noop} onDelete={noop} onOpenPart={noop} />
      </GeometryStoreProvider>
    </GeometryEditorServicePortsProvider>,
  );
  const note = document.querySelector('.field-source-note')!;
  expect(note.textContent).toBe('Roof from Fabric › Flat roof.');
});

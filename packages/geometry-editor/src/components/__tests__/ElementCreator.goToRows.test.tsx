// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { GeometryEditorServicePortsProvider } from '../../../../geometry-editor-host/src/editorServicePorts';
import { unavailableGeometryWorkspaceResourcePort } from '../../../../geometry-editor-host/src/workspaceResourcePort';
import { emptyGeometryInspectorContributions } from '../../../../geometry-editor-host/src/inspectorContributions';
import { canonicalGeometrySchemaPort } from '../../lib/geometrySchemaPort';
import { ElementCreator } from '../ElementCreator';
import { goToTarget } from '../canvas/elementsZonesPanelModel';
import { createGeometryStore, GeometryStoreProvider } from '../../stores/geometryStore';

/**
 * A wall fitted under a roof that is gone: its message names the Shape rows (`WALL_SHAPE_FIELD`), where the fix (set
 * the top to Flat or Custom) is. Going to it, as every surface does (`goToTarget`), opens the rows at the Shape row.
 */
describe('a message on a wall shape goes to the Shape rows', () => {
  it('opens the Shape rows and goes to them, once', async () => {
    const store = createGeometryStore({ defaultDefaultsPath: null, schemaPort: canonicalGeometrySchemaPort });
    store.getState().addZone({ name: 'Zone 1', floorArea: 16, height: 2.5, volume: 40 });
    const zoneId = store.getState().zones[0]!.id;
    store.getState().addElements([{ zoneId, type: 'BuildingElementOpaque', name: 'Gable wall', height: 5, pitch: 90,
      coordinates: [{ x: 0, y: 0, z: 0 }, { x: 4, y: 0, z: 0 }],
      extra_json: { geometry_face: { kind: 'profiled-line-face', top_mode: 'roof', top_profile: [{ t: 0, h: 3 }, { t: 0.5, h: 5 }, { t: 1, h: 3 }],
        bottom_profile: [{ t: 0, h: 0 }, { t: 1, h: 0 }] } } },
    { zoneId, type: 'BuildingElementOpaque', name: 'Other wall', height: 2.5, pitch: 90, coordinates: [{ x: 4, y: 0, z: 0 }, { x: 4, y: 4, z: 0 }] }] as never);
    const [id, otherId] = store.getState().elementIds as [string, string];
    const issue = store.getState().validateElement(store.getState().elementsById[id]!).issues.find((candidate) => candidate.message.includes('No roof is over'))!;
    let selection: unknown = null;
    const goTo = () => goToTarget({ elementsById: store.getState().elementsById, clearElementSelection: vi.fn(), setSelectedElementIds: vi.fn(),
      setSelection: (next) => { selection = next; }, requestGoTo: store.getState().requestGoTo, closeSpaceLabeller: vi.fn() }, { elementId: id, fieldKey: issue.fieldKey });
    goTo();
    expect(selection).toEqual({ type: 'element', id });
    expect(store.getState().goToRequest).toMatchObject({ id, fieldKey: 'geometry_face' });

    const editor = (current: unknown) => (
      <GeometryEditorServicePortsProvider schemaPort={canonicalGeometrySchemaPort} workspaceResourcePort={unavailableGeometryWorkspaceResourcePort}>
        <GeometryStoreProvider store={store}>
          <ElementCreator selection={current as never} setSelection={vi.fn()} useCard={false} inspectorContributions={emptyGeometryInspectorContributions} />
        </GeometryStoreProvider>
      </GeometryEditorServicePortsProvider>
    );
    const view = render(editor(selection));
    const shape = () => screen.getByRole('button', { name: /^Shape: / });
    const shapeRow = () => shape().closest('.opening-shape-row')!;
    await waitFor(() => expect(shapeRow()).toHaveAttribute('data-signposted'));
    expect(shape()).toHaveAttribute('aria-expanded', 'true');
    expect(shapeRow()).toHaveAttribute('data-field-key', 'geometry_face');
    expect(screen.getByText('Top (m above base)')).toBeTruthy();
    expect(store.getState().goToRequest).toBeNull();
    shapeRow().removeAttribute('data-signposted');

    // The go-to landed once: closing and opening the rows again goes nowhere.
    fireEvent.click(shape());
    fireEvent.click(shape());
    expect(shapeRow()).not.toHaveAttribute('data-signposted');

    // The same message again lands again.
    act(() => goTo());
    await waitFor(() => expect(shapeRow()).toHaveAttribute('data-signposted'));
    shapeRow().removeAttribute('data-signposted');

    // Another wall opens as it is: its Shape rows closed, not signposted.
    view.rerender(editor({ type: 'element', id: otherId }));
    await waitFor(() => expect(screen.getByDisplayValue('Other wall')).toBeTruthy());
    expect(shape()).toHaveAttribute('aria-expanded', 'false');
    expect(shapeRow()).not.toHaveAttribute('data-signposted');
  });
});

/** A wall with no Shape rows (a 3D face) has no row for the shape: its go-to ends, so it never lands later. */
describe('a go-to to the shape of a wall with no Shape rows', () => {
  it('ends', async () => {
    const store = createGeometryStore({ defaultDefaultsPath: null, schemaPort: canonicalGeometrySchemaPort });
    store.getState().addZone({ name: 'Zone 1', floorArea: 16, height: 2.5, volume: 40 });
    const zoneId = store.getState().zones[0]!.id;
    store.getState().addElements([{ zoneId, type: 'BuildingElementOpaque', name: 'Face wall', height: 2.5, pitch: 90,
      coordinates: [{ x: 0, y: 0, z: 0 }, { x: 4, y: 0, z: 0 }], extra_json: { geometry_face: { kind: 'planar-face-3d' } } }] as never);
    const id = store.getState().elementIds[0]!;
    store.getState().requestGoTo(id, 'geometry_face');
    render(
      <GeometryEditorServicePortsProvider schemaPort={canonicalGeometrySchemaPort} workspaceResourcePort={unavailableGeometryWorkspaceResourcePort}>
        <GeometryStoreProvider store={store}>
          <ElementCreator selection={{ type: 'element', id } as never} setSelection={vi.fn()} useCard={false} inspectorContributions={emptyGeometryInspectorContributions} />
        </GeometryStoreProvider>
      </GeometryEditorServicePortsProvider>,
    );
    await waitFor(() => expect(screen.getByDisplayValue('Face wall')).toBeTruthy());
    expect(screen.queryByRole('button', { name: /^Shape: / })).toBeNull();
    await waitFor(() => expect(store.getState().goToRequest).toBeNull());
  });
});

/** A zone row (`stepRows`) goes to the zone's field: the zone editor's row of it (`registerBaseFieldRefs`) takes the go-to. */
describe('a message on a zone field goes to that field', () => {
  it('lands on the zone\'s treated floor, where the area split shows it', async () => {
    const store = createGeometryStore({ defaultDefaultsPath: null, schemaPort: canonicalGeometrySchemaPort });
    store.getState().addZone({ name: 'Zone 1', floorArea: 16, height: 2.5, volume: 40 });
    store.getState().addZone({ name: 'Zone 2', floorArea: 9, height: 2.5, volume: 22.5 });
    const [zoneId, otherZoneId] = store.getState().zones.map((zone) => zone.id) as [string, string];
    let selection: unknown = null;
    const goTo = () => goToTarget({ elementsById: store.getState().elementsById, clearElementSelection: vi.fn(), setSelectedElementIds: vi.fn(),
      setSelection: (next) => { selection = next; }, requestGoTo: store.getState().requestGoTo, closeSpaceLabeller: vi.fn() }, { zoneId, fieldKey: 'floorArea' });
    goTo();
    expect(selection).toEqual({ type: 'zone', id: zoneId });
    const editor = (current: unknown) => (
      <GeometryEditorServicePortsProvider schemaPort={canonicalGeometrySchemaPort} workspaceResourcePort={unavailableGeometryWorkspaceResourcePort}>
        <GeometryStoreProvider store={store}>
          <ElementCreator selection={current as never} setSelection={vi.fn()} useCard={false} inspectorContributions={emptyGeometryInspectorContributions} />
        </GeometryStoreProvider>
      </GeometryEditorServicePortsProvider>
    );
    const view = render(editor(selection));
    const landed = () => [...view.container.querySelectorAll('[data-signposted]')];
    await waitFor(() => expect(store.getState().goToRequest).toBeNull());
    expect(landed()).toHaveLength(1);
    expect(landed()[0]).toHaveTextContent('Treated floor');
    landed()[0]!.removeAttribute('data-signposted');

    // The same message again lands again.
    act(() => goTo());
    await waitFor(() => expect(landed()).toHaveLength(1));
    landed()[0]!.removeAttribute('data-signposted');

    // Another zone (its floor area, 9 m², shows) opens as it is: nothing signposted.
    view.rerender(editor({ type: 'zone', id: otherZoneId }));
    await waitFor(() => expect(screen.getByDisplayValue('9')).toBeTruthy());
    expect(landed()).toHaveLength(0);
  });
});

/** The Space Labeller holds the details panel's place: a go-to closes it, so the editor of the element or zone shows. */
describe('a go-to while the Space Labeller is open', () => {
  it.each(['element', 'zone'])('closes the Space Labeller and selects the %s', (kind) => {
    const store = createGeometryStore({ defaultDefaultsPath: null, schemaPort: canonicalGeometrySchemaPort });
    store.getState().addZone({ name: 'Zone 1', floorArea: 16, height: 2.5, volume: 40 });
    const zoneId = store.getState().zones[0]!.id;
    store.getState().addElements([{ zoneId, type: 'BuildingElementOpaque', name: 'Wall', height: 2.5, pitch: 90, coordinates: [{ x: 0, y: 0, z: 0 }, { x: 4, y: 0, z: 0 }] }] as never);
    const id = kind === 'zone' ? zoneId : store.getState().elementIds[0]!;
    store.getState().openSpaceLabeller(zoneId);
    goToTarget(store.getState(), kind === 'zone' ? { zoneId, fieldKey: 'floorArea' } : { elementId: id, fieldKey: 'height' });
    expect(store.getState()).toMatchObject({ spaceLabellerOpen: false, selection: { type: kind, id }, goToRequest: { id } });
  });
});

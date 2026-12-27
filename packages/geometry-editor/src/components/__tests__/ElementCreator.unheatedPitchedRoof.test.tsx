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
import { currentUndoToast, undoOfferedChange } from '../../lib/undoToast';
import { registerFakeFabricPresets } from '../../lib/__tests__/fakeFabricPresets';
import { MultiSelectPanel } from '../MultiSelectPanel';

registerFakeFabricPresets();

const plan = [{ x: 0, y: 0, z: 3 }, { x: 4, y: 0, z: 3 }, { x: 4, y: 3, z: 3 }, { x: 0, y: 3, z: 3 }];
const roof = (pitch: number) => ({
  id: 'r', type: 'BuildingElementOpaque', name: 'Roof', zoneId: 'z', width: 4, height: 3, area: 12, base_height: 3,
  orientation360: 180, pitch, coordinates: plan,
}) as unknown as Element;

const renderRoof = (element: Element) => {
  const store = createGeometryStore({ defaultDefaultsPath: null, schemaPort: canonicalGeometrySchemaPort });
  store.setState({ zones: [{ id: 'z', name: 'Zone 1', floorArea: 12, height: 2.4, volume: 28.8 }] } as never);
  store.setState({ elementsById: { r: element }, elementIds: ['r'], defaultsLoading: false } as never);
  render(
    <GeometryEditorServicePortsProvider schemaPort={canonicalGeometrySchemaPort} workspaceResourcePort={unavailableGeometryWorkspaceResourcePort}>
      <GeometryStoreProvider store={store}>
        <ElementCreator selection={{ type: 'element', id: 'r' } as never} setSelection={vi.fn()} useCard={false}
          workspaceResourcePort={unavailableGeometryWorkspaceResourcePort} inspectorContributions={emptyGeometryInspectorContributions} />
      </GeometryStoreProvider>
    </GeometryEditorServicePortsProvider>,
  );
  return store;
};

// A sloped roof with no answer shows neither Yes nor No, and No stores the answer: the run asks for it.
it('shows a blank unheated pitched roof as unanswered on a sloped roof, and No answers it', () => {
  const store = renderRoof(roof(30));
  const choice = screen.getByRole('group', { name: 'Unheated pitched roof' });
  expect(within(choice).getByRole('button', { name: 'No' }).getAttribute('aria-pressed')).toBe('false');
  expect(within(choice).getByRole('button', { name: 'Yes' }).getAttribute('aria-pressed')).toBe('false');
  fireEvent.click(within(choice).getByRole('button', { name: 'No' }));
  expect((store.getState().elementsById.r as { is_unheated_pitched_roof?: boolean }).is_unheated_pitched_roof).toBe(false);
});

// The converter refuses a loft's insulation location on a heated slope, and the panel has no field to change it.
it('No takes a loft\'s insulation off the slope, and the notice gives its values', () => {
  const store = renderRoof({ ...roof(30), is_unheated_pitched_roof: true, extra_json: { insulation_location: 'at_joists', insulation_thickness: 150 } } as Element);
  store.getState().saveToHistory('drawn');
  fireEvent.click(within(screen.getByRole('group', { name: 'Unheated pitched roof' })).getByRole('button', { name: 'No' }));
  expect(store.getState().elementsById.r!.extra_json).toEqual({ insulation_location: 'at_rafters' });
  expect(currentUndoToast()?.message).toBe('Roof: the insulation location of the slope changed from At joists to At rafters, because the insulation of a heated slope is in the slope. Roof: the loft insulation set on the slope (insulation thickness 150 mm) is left out, because it was the insulation of the loft. Enter the U-value of the slope.');
});

it('No on several slopes takes it off each, in one notice with one Undo', () => {
  const store = createGeometryStore({ defaultDefaultsPath: null, schemaPort: canonicalGeometrySchemaPort });
  store.setState({ zones: [{ id: 'z', name: 'Zone 1', floorArea: 12, height: 2.4, volume: 28.8 }] } as never);
  const loft = (id: string) => ({ ...roof(30), id, name: `Roof ${id}`, is_unheated_pitched_roof: true, extra_json: { insulation_location: 'at_joists' } }) as Element;
  store.setState({ elementsById: { a: loft('a'), b: loft('b') }, elementIds: ['a', 'b'], selectedElementIds: ['a', 'b'], defaultsLoading: false } as never);
  store.getState().saveToHistory('drawn');
  render(
    <GeometryEditorServicePortsProvider schemaPort={canonicalGeometrySchemaPort} workspaceResourcePort={unavailableGeometryWorkspaceResourcePort}>
      <GeometryStoreProvider store={store}><MultiSelectPanel selectedElementIds={['a', 'b']} onDelete={() => {}} /></GeometryStoreProvider>
    </GeometryEditorServicePortsProvider>,
  );
  fireEvent.change(screen.getByRole('combobox', { name: /Unheated pitched roof/ }), { target: { value: 'false' } });
  expect(['a', 'b'].map((id) => store.getState().elementsById[id]!.extra_json)).toEqual([{ insulation_location: 'at_rafters' }, { insulation_location: 'at_rafters' }]);
  expect(currentUndoToast()?.message).toMatch(/Roof a: the insulation location .* to At rafters, .* Roof b: the insulation location .* to At rafters, /);
  expect(undoOfferedChange()).toBe(true);
  expect(Object.values(store.getState().elementsById).map((e) => e.extra_json?.insulation_location)).toEqual(['at_joists', 'at_joists']);
});

// A flat roof is never a pitched roof: the panel does not ask, and the converter writes No.
it('does not show the choice on a flat roof', () => {
  renderRoof(roof(0));
  expect(screen.queryByRole('group', { name: 'Unheated pitched roof' })).toBeNull();
});

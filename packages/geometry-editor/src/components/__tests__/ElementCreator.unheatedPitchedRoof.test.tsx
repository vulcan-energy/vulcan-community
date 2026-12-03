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

const plan = [{ x: 0, y: 0, z: 3 }, { x: 4, y: 0, z: 3 }, { x: 4, y: 3, z: 3 }, { x: 0, y: 3, z: 3 }];
const roof = (pitch: number) => ({
  id: 'r', type: 'BuildingElementOpaque', name: 'Roof', zoneId: 'z', width: 4, height: 3, area: 12, base_height: 3,
  orientation360: 180, pitch, coordinates: plan,
}) as unknown as Element;

const renderRoof = (element: Element) => {
  const store = createGeometryStore({ defaultDefaultsPath: null, schemaPort: canonicalGeometrySchemaPort });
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

// A flat roof is never a pitched roof: the panel does not ask, and the converter writes No.
it('does not show the choice on a flat roof', () => {
  renderRoof(roof(0));
  expect(screen.queryByRole('group', { name: 'Unheated pitched roof' })).toBeNull();
});

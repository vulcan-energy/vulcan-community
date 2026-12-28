// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { act, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { expect, it, vi } from 'vitest';
import { GeometryEditorServicePortsProvider } from '../../../../geometry-editor-host/src/editorServicePorts';
import { unavailableGeometryWorkspaceResourcePort } from '../../../../geometry-editor-host/src/workspaceResourcePort';
import { emptyGeometryInspectorContributions } from '../../../../geometry-editor-host/src/inspectorContributions';
import { canonicalGeometrySchemaPort } from '../../lib/geometrySchemaPort';
import { ElementCreator } from '../ElementCreator';
import type { Element } from '../../geometry/types';
import { createGeometryStore, GeometryStoreProvider } from '../../stores/geometryStore';

const wall = { id: 'w3', type: 'BuildingElementOpaque', name: 'Wall 3', coordinates: [{ x: -1, y: 0, z: 0 }, { x: -1, y: 3, z: 0 }] } as unknown as Element;
const parapet = { ...wall, id: 'p', name: 'Parapet', coordinates: [{ x: 0, y: -9, z: 1 }, { x: 4, y: -9, z: 1 }] } as Element;
const pv = {
  id: 'pv', type: 'OnSiteGeneration', name: 'PV South', pitch: 35, orientation360: 180,
  coordinates: [{ x: 0, y: 0, z: 5 }, { x: 4, y: 0, z: 5 }, { x: 4, y: 2, z: 5 }, { x: 0, y: 2, z: 5 }],
  extra_json: { panel_count: 10 },
} as unknown as Element;

const renderPv = (more: Record<string, Element> = {}) => {
  const store = createGeometryStore({ defaultDefaultsPath: null, schemaPort: canonicalGeometrySchemaPort });
  store.setState({ elementsById: { pv, w3: wall, p: parapet, ...more }, elementIds: ['pv', 'w3', 'p', ...Object.keys(more)], defaultsLoading: false } as never);
  store.getState().setTargetValidation({ hemVersion: '1.0.0a9', items: [], elementsById: store.getState().elementsById, pvShading: { 'PV South': [
    { source: 'Wall 3', shading: { type: 'sidefinleft', depth: 1.2, distance: 0.5 }, shaded: 0.123 },
    { source: 'Parapet', shading: { type: 'obstacle', height: 6, distance: 9 }, shaded: 0.004 },
  ] } });
  render(
    <GeometryEditorServicePortsProvider schemaPort={canonicalGeometrySchemaPort} workspaceResourcePort={unavailableGeometryWorkspaceResourcePort}>
      <GeometryStoreProvider store={store}>
        <ElementCreator selection={{ type: 'global', id: 'pv' } as never} setSelection={vi.fn()} useCard={false}
          inspectorContributions={emptyGeometryInspectorContributions} />
      </GeometryStoreProvider>
    </GeometryEditorServicePortsProvider>,
  );
  return store;
};
const lines = () => [...document.querySelectorAll('[data-pv-shading-item]')].map((line) => line.textContent);

it('turns a close shading item from the drawing off and on again', async () => {
  const store = renderPv();
  expect(lines()).toEqual(['Wall 3, left side: 12% less sun Turn off', 'Parapet, in front: under 1% less sun Turn off']);
  const user = userEvent.setup();
  await user.click(screen.getByRole('button', { name: 'Turn off Wall 3' }));
  expect(store.getState().elementsById.pv.extra_json).toMatchObject({ panel_count: 10, _pv_shading_off: ['Wall 3'] });
  // A Turn off click is not a drawing change: the figures stay.
  expect(lines()[0]).toBe('Wall 3, left side: 12% less sun, off Turn on');
  await user.click(screen.getByRole('button', { name: 'Turn on Wall 3' }));
  expect(store.getState().elementsById.pv.extra_json).toEqual({ panel_count: 10 });
});

it('shows the walls without figures once the drawing has changed since the check', () => {
  const store = renderPv();
  act(() => store.setState((state) => ({ elementsById: { ...state.elementsById, w3: { ...wall, coordinates: [{ x: -2, y: 0, z: 0 }, { x: -2, y: 3, z: 0 }] } as Element } })));
  expect(lines()).toEqual(['Wall 3, left side Turn off', 'Parapet, in front Turn off']);
});

it('names each wall as it is now: a rename since the check turns off the renamed wall, and keeps one already off', async () => {
  const store = renderPv();
  const user = userEvent.setup();
  act(() => store.getState().updateElement('w3', { name: 'Garden wall' }));
  expect(lines()[0]).toBe('Garden wall, left side: 12% less sun Turn off');
  await user.click(screen.getByRole('button', { name: 'Turn off Garden wall' }));
  expect(store.getState().elementsById.pv.extra_json).toMatchObject({ _pv_shading_off: ['Garden wall'] });
  act(() => store.getState().updateElement('w3', { name: 'Side' }));
  expect(lines()[0]).toBe('Side, left side: 12% less sun, off Turn on');
  await user.click(screen.getByRole('button', { name: 'Turn on Side' }));
  expect(store.getState().elementsById.pv.extra_json).toEqual({ panel_count: 10 });
});

it('keeps the list of a panel renamed since the check, and drops a wall that is gone', () => {
  const store = renderPv();
  act(() => store.getState().updateElement('pv', { name: 'PV roof' }));
  expect(lines()).toHaveLength(2);
  act(() => store.getState().removeElement('p'));
  expect(lines()).toEqual(['Wall 3, left side Turn off']);
});

it('turns off every wall of a name two zones hold, under the names they have now', async () => {
  const store = renderPv({ other: { ...wall, id: 'other', zoneId: 'z2' } as Element });
  act(() => store.getState().updateElement('other', { name: 'Annexe wall' }));
  expect(lines()[0]).toBe('Wall 3 and Annexe wall, left side: 12% less sun Turn off');
  await userEvent.setup().click(screen.getByRole('button', { name: 'Turn off Wall 3 and Annexe wall' }));
  expect(store.getState().elementsById.pv.extra_json).toMatchObject({ _pv_shading_off: ['Wall 3', 'Annexe wall'] });
  expect(lines()[0]).toBe('Wall 3 and Annexe wall, left side: 12% less sun, off Turn on');
});

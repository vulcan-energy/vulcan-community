// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { act, fireEvent, render, screen } from '@testing-library/react';
import { expect, it } from 'vitest';
import { GeometryEditorServicePortsProvider } from '../../../../geometry-editor-host/src/editorServicePorts';
import { unavailableGeometryWorkspaceResourcePort } from '../../../../geometry-editor-host/src/workspaceResourcePort';
import { canonicalGeometrySchemaPort } from '../../lib/geometrySchemaPort';
import { CONTEXT_SHADING_IN_RUN_KEY, CONTEXT_SHADING_KIND_KEY, contextShadingLeftOut } from '../../lib/contextShadingGeometry';
import { MultiSelectPanel } from '../MultiSelectPanel';
import type { Element } from '../../geometry/types';
import { createGeometryStore, GeometryStoreProvider } from '../../stores/geometryStore';

const tree = (id: string, inRun?: boolean): Element => ({
  id, name: id, type: 'ContextShading', shading_type: 'obstacle', start_angle: 10, end_angle: 40, distance: 5, height: 6,
  parent_element: 'DefaultCentre', coordinates: [{ x: 0, y: 10, z: 0 }, { x: 4, y: 10, z: 0 }, { x: 4, y: 12, z: 0 }],
  extra_json: { [CONTEXT_SHADING_KIND_KEY]: 'tree', ...(inRun === undefined ? {} : { [CONTEXT_SHADING_IN_RUN_KEY]: inRun }) },
}) as unknown as Element;
const drawn = (id: string): Element => ({ ...tree(id), extra_json: {} }) as Element;

const panel = (elements: Element[]) => {
  const store = createGeometryStore({ defaultDefaultsPath: null, schemaPort: canonicalGeometrySchemaPort });
  const ids = elements.map((e) => e.id);
  store.setState({ elementsById: Object.fromEntries(elements.map((e) => [e.id, e])), elementIds: ids, selectedElementIds: ids, defaultsLoading: false } as never);
  render(
    <GeometryEditorServicePortsProvider schemaPort={canonicalGeometrySchemaPort} workspaceResourcePort={unavailableGeometryWorkspaceResourcePort}>
      <GeometryStoreProvider store={store}>
        <MultiSelectPanel selectedElementIds={ids} onDelete={() => {}} />
      </GeometryStoreProvider>
    </GeometryEditorServicePortsProvider>,
  );
  const out = () => ids.map((id) => contextShadingLeftOut(store.getState().elementsById[id]!));
  return { store, out, select: () => screen.getByRole('combobox', { name: 'In the run' }) as HTMLSelectElement,
    choose: (value: 'yes' | 'no') => { fireEvent.change(screen.getByRole('combobox', { name: 'In the run' }), { target: { value } }); } };
};

it('shows Yes or No when the groups agree, and writes every group in one undo step', () => {
  const out = panel([tree('T1', false), tree('T2', false), tree('T3', false)]);
  act(() => out.store.getState().saveToHistory('opened'));
  expect(out.select()).toHaveValue('no');
  out.choose('yes');
  expect(out.out()).toEqual([false, false, false]);
  expect(out.store.getState().elementsById.T2!.extra_json).toMatchObject({ [CONTEXT_SHADING_IN_RUN_KEY]: true, [CONTEXT_SHADING_KIND_KEY]: 'tree' });
  expect(out.select()).toHaveValue('yes');
  act(() => out.store.getState().undo());
  expect(out.out()).toEqual([true, true, true]);
});

it('shows the mixed state when the groups differ, and one choice sets all', () => {
  const out = panel([tree('T1', false), tree('T2', true), tree('T3', false)]);
  expect(out.select().selectedOptions[0]!.textContent).toBe('2 values');
  out.choose('no');
  expect(out.out()).toEqual([true, true, true]);
});

it('changes only the objects that have the control, and says how many it left', () => {
  const out = panel([tree('T1', false), drawn('D1')]);
  out.choose('yes');
  expect(out.out()).toEqual([false, false]);
  expect(out.store.getState().elementsById.D1!.extra_json).not.toHaveProperty(CONTEXT_SHADING_IN_RUN_KEY);
  expect(screen.getByText(/1 object not changed/)).toBeTruthy();
});

it('shows no control when no selected object takes it', () => {
  panel([drawn('D1'), drawn('D2')]);
  expect(screen.queryByRole('combobox', { name: 'In the run' })).toBeNull();
});

it('shows the control on the External shading tab only, and leaves a selected wall untouched', () => {
  const wall = { id: 'W1', name: 'W1', type: 'BuildingElementOpaque', zoneId: 'z', coordinates: [{ x: 0, y: 0, z: 0 }, { x: 4, y: 0, z: 0 }], width: 4, height: 2.4, pitch: 90, extra_json: {} } as unknown as Element;
  const out = panel([tree('T1', false), tree('T2', true), wall]);
  const shadingTab = screen.getByRole('button', { name: 'External shading 2' });
  const wallTab = screen.getAllByRole('button').find((b) => b.classList.contains('multi-select-tab__select') && b !== shadingTab)!;
  fireEvent.click(wallTab);
  expect(screen.queryByRole('combobox', { name: 'In the run' })).toBeNull();
  fireEvent.click(shadingTab);
  out.choose('yes');
  expect(out.out().slice(0, 2)).toEqual([false, false]);
  expect(out.store.getState().elementsById.W1).toEqual(wall);
});

// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { GeometryEditorServicePortsProvider } from '../../../../geometry-editor-host/src/editorServicePorts';
import { unavailableGeometrySchemaPort } from '../../../../geometry-editor-host/src/schemaPort';
import { unavailableGeometryWorkspaceResourcePort } from '../../../../geometry-editor-host/src/workspaceResourcePort';
import { emptyGeometryInspectorContributions } from '../../../../geometry-editor-host/src/inspectorContributions';
import { ElementCreator } from '../ElementCreator';
import type { Element } from '../../geometry/types';
import { createGeometryStore, GeometryStoreProvider } from '../../stores/geometryStore';

afterEach(cleanup);

const floors = [
  { id: 'floor-0', name: 'Ground floor', zIndex: 0 },
  { id: 'floor-1', name: 'First floor', zIndex: 1 },
];

function open(elements: Element[], id: string, selection: { type: 'element' | 'global' | 'zone'; id: string } = { type: 'element', id }) {
  const store = createGeometryStore({ defaultDefaultsPath: null });
  store.setState({
    elementsById: Object.fromEntries(elements.map((element) => [element.id, element])),
    elementIds: elements.map((element) => element.id),
    zones: [{ id: 'zone', name: 'Zone 1', floorArea: 1, height: 2 }],
    floors,
  } as never);
  render(
    <GeometryEditorServicePortsProvider schemaPort={unavailableGeometrySchemaPort} workspaceResourcePort={unavailableGeometryWorkspaceResourcePort}>
      <GeometryStoreProvider store={store}>
        <ElementCreator selection={selection as never} setSelection={vi.fn()} useCard={false} inspectorContributions={emptyGeometryInspectorContributions} />
      </GeometryStoreProvider>
    </GeometryEditorServicePortsProvider>,
  );
  return store;
}

const wall = {
  id: 'wall', type: 'BuildingElementOpaque', name: 'Wall (S)', zoneId: 'zone', pitch: 90, orientation360: 180,
  coordinates: [{ x: 0, y: 0, z: 0 }, { x: 4, y: 0, z: 0 }],
} as unknown as Element;

it('heads the editor EDIT, the name and the floor; then the type and the shape', () => {
  open([wall], 'wall');
  const header = document.querySelector('.element-editor-header')!;
  expect(within(header as HTMLElement).getByRole('heading', { name: 'Edit' })).toHaveClass('controls-label');
  expect(within(header as HTMLElement).getByDisplayValue('Wall (S)')).toHaveAttribute('id', 'geometry-element-name-input');
  expect(within(header as HTMLElement).getByRole('combobox', { name: 'Floor' })).toBeInTheDocument();
  const row = document.querySelector('.element-editor-meta-row') as HTMLElement;
  expect(within(row).getByRole('button', { name: 'Element type' })).toHaveTextContent('External surface');
  expect(within(row).getByRole('combobox', { name: 'Shape' })).toHaveValue('line');
  expect(row.querySelector('.element-editor-meta-control--shape .standard-dropdown-quiet__label')).toHaveTextContent(/^Line$/);
});

// The closed floor control shows the floor code; its list keeps the full names.
it('shows the floor code, and lists each floor in full', () => {
  const store = open([wall], 'wall');
  const floor = screen.getByRole('combobox', { name: 'Floor' });
  expect(within(floor).getAllByRole('option').map((option) => option.textContent)).toEqual(['F1: Ground', 'F2']);
  const shown = () => floor.closest('.element-editor-meta-control--floor')!.querySelector('.standard-dropdown-quiet__label');
  expect(shown()).toHaveTextContent(/^F1$/);
  // The full name in its hint; a screen reader reads the chosen option, "F1: Ground".
  expect(floor).toHaveAccessibleDescription('F1: Ground');
  expect(floor.querySelector('option:checked')).toHaveTextContent('F1: Ground');
  fireEvent.change(floor, { target: { value: '1' } });
  expect(store.getState().elementsById.wall?.coordinates?.[0]?.z).toBe(1);
  expect(shown()).toHaveTextContent(/^F2$/);
});

// A window's wall sets its floor: the floor reads as text, not as a list.
it('shows the floor a host sets as text', () => {
  const window = {
    id: 'window', type: 'BuildingElementTransparent', name: 'Window', zoneId: 'zone', parent_element: 'Wall (S)', pitch: 90,
    coordinates: [{ x: 1, y: 0, z: 0 }, { x: 2, y: 0, z: 0 }],
  } as unknown as Element;
  open([wall, window], 'window');
  const control = document.querySelector('.element-editor-meta-control--floor') as HTMLElement;
  expect(within(control).queryByRole('combobox')).toBeNull();
  // The code on show; its full name on hover and for a screen reader.
  expect(within(control).getByRole('status', { name: 'Floor F1: Ground' })).toHaveTextContent('F1');
  expect(control.querySelector('.element-editor-floor-readout')).toHaveAttribute('title', 'F1: Ground');
});

// A typed name has the reset to the automatic name inside the name box, as a button.
it('puts the reset to the automatic name inside the name box', () => {
  open([{ ...wall, extra_json: { _name_auto_sync: false }, name: 'My wall' } as Element], 'wall');
  const reset = screen.getByRole('button', { name: 'Reset name to automatic' });
  expect(reset.closest('.element-editor-name-field')).toContainElement(document.getElementById('geometry-element-name-input'));
});

it('heads a zone EDIT and its name', () => {
  open([wall], 'zone', { type: 'zone', id: 'zone' });
  const header = document.querySelector('.element-editor-header') as HTMLElement;
  expect(within(header).getByRole('heading', { name: 'Edit' })).toHaveClass('controls-label');
  expect(within(header).getByRole('status', { name: 'Zone name' })).toHaveTextContent('Zone 1');
});

// "Select only" in the bulk editor on a value one element holds opens this editor: Back to all gives the selection back.
it('offers Back to all N when a bulk editor narrowed the selection to this element', () => {
  const other = { ...wall, id: 'wall2', name: 'Wall (N)' } as Element;
  const store = open([wall, other], 'wall');
  expect(screen.queryByRole('button', { name: /^Back to all/ })).toBeNull();
  act(() => { store.getState().narrowSelection(['wall', 'wall2'], ['wall']); store.setState({ selectedElementIds: ['wall'] }); });
  fireEvent.click(screen.getByRole('button', { name: 'Back to all 2' }));
  expect(store.getState().selectedElementIds).toEqual(['wall', 'wall2']);
  expect(store.getState().narrowedFrom).toBeNull();
});

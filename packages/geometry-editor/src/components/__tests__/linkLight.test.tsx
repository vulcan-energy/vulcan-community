// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { parseCsvToGeometry } from '../../geometry/io/parseCsvToGeometry';
import { deletionSet } from '../../lib/deletionSet';
import { canonicalGeometrySchemaPort } from '../../lib/geometrySchemaPort';
import { createGeometryStore, GeometryStoreProvider } from '../../stores/geometryStore';
import type { Element } from '../../geometry/types';
import { LitButton, SourceNote } from '../FieldSource';
import { useLinkLight } from '../../hooks/useLinkLight';

afterEach(cleanup);

// The converter's fixture house as the editor opens it: a window in the south wall of the ground floor.
const fixture = '../../../../../crates/vulcan-model-transform/tests/fixtures/epc_full_input/new_build/cooling_pv_diverter_shading.csv';
const drawing = parseCsvToGeometry(readFileSync(join(import.meta.dirname, fixture), 'utf8'));
const elements = drawing.elements as Element[];
const id = (name: string) => elements.find((element) => element.name === name)!.id;
const wall = id('Wall (S)');
const window = id('Window');

function model() {
  const store = createGeometryStore({ defaultDefaultsPath: null, schemaPort: canonicalGeometrySchemaPort });
  store.setState({ zones: drawing.zones, elementsById: Object.fromEntries(elements.map((e) => [e.id, e])), elementIds: elements.map((e) => e.id) } as never);
  return store;
}

it('lights the element a source note names on hover and focus, clears it on leave and blur, and selects it on click', () => {
  const store = model();
  const onGo = vi.fn();
  const { unmount } = render(
    <GeometryStoreProvider store={store}>
      <SourceNote link="Wall (S)" onGo={onGo} lightIds={[wall]}>from</SourceNote>
    </GeometryStoreProvider>,
  );
  const link = screen.getByRole('button', { name: 'Wall (S)' });
  fireEvent.mouseEnter(link);
  expect(store.getState().hoveredElementIds).toEqual([wall]);
  fireEvent.mouseLeave(link);
  expect(store.getState().hoveredElementIds).toEqual([]);
  fireEvent.focus(link);
  expect(store.getState().hoveredElementIds).toEqual([wall]);
  fireEvent.blur(link);
  expect(store.getState().hoveredElementIds).toEqual([]);
  fireEvent.click(link);
  expect(onGo).toHaveBeenCalledOnce();
  // A link that goes while lit (its click opened another panel) takes its light with it.
  fireEvent.focus(link);
  unmount();
  expect(store.getState().hoveredElementIds).toEqual([]);
});

it('leaves a light another control set since', () => {
  const store = model();
  render(
    <GeometryStoreProvider store={store}>
      <SourceNote link="Wall (S)" onGo={() => {}} lightIds={[wall]}>from</SourceNote>
    </GeometryStoreProvider>,
  );
  const link = screen.getByRole('button', { name: 'Wall (S)' });
  fireEvent.mouseEnter(link);
  store.getState().hoverElement(window);
  fireEvent.mouseLeave(link);
  expect(store.getState().hoveredElementIds[0]).toBe(window);
});

it('lights what a delete would remove: the wall and the window it holds', () => {
  const store = model();
  render(
    <GeometryStoreProvider store={store}>
      <LitButton lightIds={() => deletionSet(store.getState().elementsById, [wall]).ids}>Delete</LitButton>
    </GeometryStoreProvider>,
  );
  fireEvent.mouseEnter(screen.getByRole('button', { name: 'Delete' }));
  expect(store.getState().hoveredElementIds).toEqual(deletionSet(store.getState().elementsById, [wall]).ids);
  expect(store.getState().hoveredElementIds).toEqual(expect.arrayContaining([wall, window]));
});

it('hovers an element by id, and clears for one the model does not hold', () => {
  const store = model();
  store.getState().hoverElement(window);
  expect(store.getState().hoveredElementIds[0]).toBe(window);
  store.getState().hoverElement('not-in-the-model');
  expect(store.getState().hoveredElementIds).toEqual([]);
});

it('an Elements row lights its element with its links, and its blur or unmount leaves a hover the canvas set since', () => {
  const store = model();
  function Row() {
    const light = useLinkLight(window);
    return <button type="button" {...light}>Window</button>;
  }
  const { unmount } = render(<GeometryStoreProvider store={store}><Row /></GeometryStoreProvider>);
  const row = screen.getByRole('button', { name: 'Window' });
  fireEvent.focus(row);
  expect(store.getState()).toMatchObject({ hoveredElementIds: [window], hoverWithLinks: true });
  store.getState().hoverElement(wall);
  fireEvent.blur(row);
  expect(store.getState().hoveredElementIds).toEqual([wall]);
  fireEvent.focus(row);
  store.getState().hoverElement(wall);
  unmount();
  expect(store.getState().hoveredElementIds).toEqual([wall]);
});

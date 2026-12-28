// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { expect, it } from 'vitest';
import { GeometryEditorServicePortsProvider } from '../../../../geometry-editor-host/src/editorServicePorts';
import { unavailableGeometryWorkspaceResourcePort } from '../../../../geometry-editor-host/src/workspaceResourcePort';
import { canonicalGeometrySchemaPort } from '../../lib/geometrySchemaPort';
import { parseCsvToGeometry } from '../../geometry/io/parseCsvToGeometry';
import { PART_GEOMETRY_LOCKED, PART_NOT_COPIED } from '../../lib/partGeometryLock';
import { MultiSelectPanel } from '../MultiSelectPanel';
import type { Element } from '../../geometry/types';
import { createGeometryStore, GeometryStoreProvider } from '../../stores/geometryStore';

// A bungalow with a box bay: its walls are drawn by the bay.
const fixture = readFileSync(join(import.meta.dirname, '../../../../../crates/vulcan-model-transform/tests/fixtures/bay_roofs/bungalow_run_on_cold_loft.csv'), 'utf8');
const elements = parseCsvToGeometry(fixture).elements as Element[];
const idOf = (name: string) => elements.find((e) => e.name === name)!.id;

const panel = (names: string[]) => {
  const port = { ...canonicalGeometrySchemaPort, targetRules: () => ({ constructionBands: true }) };
  const store = createGeometryStore({ defaultDefaultsPath: null, schemaPort: port });
  const ids = names.map(idOf);
  store.setState({ elementsById: Object.fromEntries(elements.map((e) => [e.id, e])), elementIds: elements.map((e) => e.id),
    selectedElementIds: ids, defaultsLoading: false } as never);
  render(
    <GeometryEditorServicePortsProvider schemaPort={port} workspaceResourcePort={unavailableGeometryWorkspaceResourcePort}>
      <GeometryStoreProvider store={store}>
        <MultiSelectPanel selectedElementIds={ids} onDelete={() => {}} />
      </GeometryStoreProvider>
    </GeometryEditorServicePortsProvider>,
  );
  return store;
};

it('does not move, size or copy some of a bay\'s walls, and says why', () => {
  panel(['Bay 1 front', 'Bay 1 left side']);
  fireEvent.click(screen.getByRole('button', { name: /^Arrange/ }));
  for (const name of ['Mirror', 'Rotate']) {
    expect(screen.getByRole('button', { name })).toHaveAttribute('aria-disabled', 'true');
    expect(screen.getByRole('button', { name })).toHaveAccessibleDescription(PART_GEOMETRY_LOCKED);
  }
  expect(screen.getByRole('button', { name: 'Duplicate' })).toHaveAttribute('aria-disabled', 'true');
  expect(screen.getByRole('button', { name: 'Duplicate' })).toHaveAccessibleDescription(PART_NOT_COPIED);
  expect(screen.getByRole('textbox', { name: 'Height (m)' })).toBeDisabled();
});

it('moves, sizes and copies walls that are not a part\'s', () => {
  const plain = elements.filter((e) => e.type === 'BuildingElementOpaque' && e.coordinates?.length === 2 && !e.name.startsWith('Bay')).slice(0, 2);
  panel(plain.map((e) => e.name));
  fireEvent.click(screen.getByRole('button', { name: /^Arrange/ }));
  expect(screen.getByRole('button', { name: 'Mirror' })).not.toHaveAttribute('aria-disabled');
  expect(screen.getByRole('button', { name: 'Duplicate' })).not.toHaveAttribute('aria-disabled');
  expect(screen.getByRole('textbox', { name: 'Height (m)' })).toBeEnabled();
});

it('refuses to copy a bay\'s walls without their wall, but copies a floor selected with them', () => {
  const floor = elements.find((e) => e.type === 'BuildingElementGround' && !e.name.startsWith('Bay'))!;
  const store = panel(['Bay 1 front', floor.name]);
  const tabs = within(screen.getByRole('group', { name: 'Selected elements' }));
  const duplicate = screen.getByRole('button', { name: 'Duplicate' });
  // Walls in view: neither choice can be copied, so the button is off, says why and opens nothing.
  fireEvent.click(tabs.getByRole('button', { name: 'Walls 1' }));
  expect(duplicate).toHaveAttribute('aria-disabled', 'true');
  expect(duplicate).toHaveAccessibleDescription(PART_NOT_COPIED);
  expect(duplicate.querySelector('svg')).toBeNull();
  fireEvent.click(duplicate);
  expect(screen.queryByRole('group', { name: 'Duplicate' })).toBeNull();
  fireEvent.click(tabs.getByRole('button', { name: 'Floor 1' }));
  expect(duplicate.querySelector('svg')).not.toBeNull();
  fireEvent.click(duplicate);
  const choices = within(screen.getByRole('group', { name: 'Duplicate' }));
  const before = store.getState().elementIds.length;
  expect(choices.getByRole('button', { name: 'All 2' })).toHaveAttribute('aria-disabled', 'true');
  expect(choices.getByRole('button', { name: 'All 2' })).toHaveAccessibleDescription(PART_NOT_COPIED);
  fireEvent.click(choices.getByRole('button', { name: 'All 2' }));
  expect(store.getState().elementIds).toHaveLength(before);
  fireEvent.click(choices.getByRole('button', { name: 'Floor 1' }));
  expect(store.getState().elementIds).toHaveLength(before + 1);
});

it('copies a bay with its wall by All when the open tab, the bay\'s floor, cannot be copied alone', () => {
  const store = panel([...elements.filter((e) => e.name.startsWith('Bay 1')).map((e) => e.name), 'Wall (S)', 'Wall (S) (2)']);
  fireEvent.click(within(screen.getByRole('group', { name: 'Selected elements' })).getByRole('button', { name: 'Floor 1' }));
  fireEvent.click(screen.getByRole('button', { name: 'Duplicate' }));
  const choices = within(screen.getByRole('group', { name: 'Duplicate' }));
  const before = store.getState().elementIds.length;
  expect(choices.getByRole('button', { name: 'Floor 1' })).toHaveAttribute('aria-disabled', 'true');
  expect(choices.getByRole('button', { name: 'Floor 1' })).toHaveAccessibleDescription(PART_NOT_COPIED);
  fireEvent.click(choices.getByRole('button', { name: 'Floor 1' }));
  expect(store.getState().elementIds).toHaveLength(before);
  const all = choices.getByRole('button', { name: /^All / });
  expect(all).not.toHaveAttribute('aria-disabled');
  fireEvent.click(all);
  expect(store.getState().elementIds.length).toBeGreaterThan(before);
});

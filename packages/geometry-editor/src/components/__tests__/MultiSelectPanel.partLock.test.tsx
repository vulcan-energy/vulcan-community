// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { render, screen } from '@testing-library/react';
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
};

it('does not move, size or copy some of a bay\'s walls, and says why', () => {
  panel(['Bay 1 front', 'Bay 1 left side']);
  for (const name of ['Mirror', 'Rotate']) {
    expect(screen.getByRole('button', { name })).toBeDisabled();
    expect(screen.getByRole('button', { name })).toHaveAttribute('title', PART_GEOMETRY_LOCKED);
  }
  expect(screen.getByRole('button', { name: 'Duplicate' })).toBeDisabled();
  expect(screen.getByRole('button', { name: 'Duplicate' })).toHaveAttribute('title', PART_NOT_COPIED);
  expect(screen.getByRole('textbox', { name: 'Height (m)' })).toBeDisabled();
});

it('moves, sizes and copies walls that are not a part\'s', () => {
  const plain = elements.filter((e) => e.type === 'BuildingElementOpaque' && e.coordinates?.length === 2 && !e.name.startsWith('Bay')).slice(0, 2);
  panel(plain.map((e) => e.name));
  expect(screen.getByRole('button', { name: 'Mirror' })).toBeEnabled();
  expect(screen.getByRole('button', { name: 'Duplicate' })).toBeEnabled();
  expect(screen.getByRole('textbox', { name: 'Height (m)' })).toBeEnabled();
});

// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only
// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterAll, afterEach, beforeAll, expect, it } from 'vitest';
import coreSchema from '../../../../../data/schemas/core-input.schema.json';
import fhsSchema from '../../../../../data/schemas/input_fhs.schema.json';
import { GeometryEditorServicePortsProvider } from '../../../../geometry-editor-host/src/editorServicePorts';
import { unavailableGeometryWorkspaceResourcePort } from '../../../../geometry-editor-host/src/workspaceResourcePort';
import {
  canonicalGeometrySchemaPort,
  configureGeometrySchemaAssetSource,
  resetGeometrySchemaAssetsForTests,
} from '../../lib/geometrySchemaPort';
import { createGeometryStore, GeometryStoreProvider } from '../../stores/geometryStore';
import { AdvancedFieldsEditor } from '../AdvancedFieldsEditor';

beforeAll(async () => {
  configureGeometrySchemaAssetSource({
    loadText: async (mode) => JSON.stringify(mode === 'fhs' ? fhsSchema : coreSchema),
  });
  await canonicalGeometrySchemaPort.preload('fhs');
});
afterAll(() => resetGeometrySchemaAssetsForTests());
afterEach(cleanup);

const port = canonicalGeometrySchemaPort;
const store = createGeometryStore({ defaultDefaultsPath: null, schemaPort: port });

function Editor({ focusFieldKey, focusFieldVersion }: { focusFieldKey?: string; focusFieldVersion?: number }) {
  return (
    <GeometryStoreProvider store={store}>
      <GeometryEditorServicePortsProvider schemaPort={port} workspaceResourcePort={unavailableGeometryWorkspaceResourcePort}>
        <AdvancedFieldsEditor elementType="BuildingElementOpaque" currentData={{}} onChange={() => {}} useFHSSchema
          workspaceResourcePort={unavailableGeometryWorkspaceResourcePort} thermalMethod="u_value"
          focusFieldKey={focusFieldKey} focusFieldVersion={focusFieldVersion} />
      </GeometryEditorServicePortsProvider>
    </GeometryStoreProvider>
  );
}

const chevron = () => screen.getByText('Advanced Fields').closest('.advanced-fields-header')!.querySelector('svg')!;

it('expands once for each new focus request, and the user can still close it', () => {
  const view = render(<Editor />);
  expect(chevron().style.transform).toBe('rotate(0deg)');

  view.rerender(<Editor focusFieldKey="u_value" focusFieldVersion={1} />);
  expect(chevron().style.transform).toBe('rotate(180deg)');

  fireEvent.click(screen.getByText('Advanced Fields'));
  view.rerender(<Editor focusFieldKey="u_value" focusFieldVersion={1} />);
  expect(chevron().style.transform).toBe('rotate(0deg)');

  view.rerender(<Editor focusFieldKey="u_value" focusFieldVersion={2} />);
  expect(chevron().style.transform).toBe('rotate(180deg)');
});

it('stays closed for a go-to to a field it does not hold: another panel lands that one', () => {
  render(<Editor focusFieldKey="not_a_field" focusFieldVersion={1} />);
  expect(chevron().style.transform).toBe('rotate(0deg)');
});

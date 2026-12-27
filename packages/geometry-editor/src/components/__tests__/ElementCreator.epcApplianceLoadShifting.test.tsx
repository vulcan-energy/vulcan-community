// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { fireEvent, render, screen } from '@testing-library/react';
import { act } from 'react';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { __setSchemaObjectForTests } from '../../lib/schemaCache';
import epcSchema from '../../../../../data/schemas/hem_epc_orchestrator_input.schema.json';
import { GeometryEditorServicePortsProvider } from '../../../../geometry-editor-host/src/editorServicePorts';
import { unavailableGeometryWorkspaceResourcePort } from '../../../../geometry-editor-host/src/workspaceResourcePort';
import { emptyGeometryInspectorContributions } from '../../../../geometry-editor-host/src/inspectorContributions';
import { canonicalGeometrySchemaPort } from '../../lib/geometrySchemaPort';
import { ElementCreator } from '../ElementCreator';
import type { Element } from '../../geometry/types';
import { createGeometryStore, GeometryStoreProvider } from '../../stores/geometryStore';

beforeAll(async () => {
  __setSchemaObjectForTests(epcSchema as never);
  await import('../AdvancedFieldsEditor');
});
afterAll(() => __setSchemaObjectForTests(null as never));

// HEM:EPC's conversion reads no load-shifting input of a dishwasher or washing machine (epc_mappings.rs
// `map_appliances`), so the form must not offer one.
it.each(['Oven', 'Dishwasher', 'Clothes_washing'])('offers no load-shifting input for a %s', async (appliancekey) => {
  const port = {
    ...canonicalGeometrySchemaPort, getRootSchema: () => epcSchema as never, getApplianceKeys: () => ['Oven', 'Dishwasher', 'Clothes_washing'],
    targetSchemaMode: () => 'core' as const, targetRules: () => ({ hemDatabaseProducts: true, constructionBands: true }),
  };
  const element = { id: 'a', type: 'Appliance', name: appliancekey, appliancekey, coordinates: [{ x: 1, y: 2, z: 0 }], extra_json: {} } as unknown as Element;
  const store = createGeometryStore({ defaultDefaultsPath: null, schemaPort: port });
  store.setState({ elementsById: { a: element }, elementIds: ['a'], defaultsLoading: false } as never);
  render(
    <GeometryEditorServicePortsProvider schemaPort={port} workspaceResourcePort={unavailableGeometryWorkspaceResourcePort}>
      <GeometryStoreProvider store={store}>
        <ElementCreator selection={{ type: 'element', id: 'a' } as never} setSelection={vi.fn()} useCard={false}
          inspectorContributions={emptyGeometryInspectorContributions} />
      </GeometryStoreProvider>
    </GeometryEditorServicePortsProvider>,
  );
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 500)); });
  // The form is up: the appliance is chosen and its advanced fields have loaded.
  // The control: the oven's schema fields do show, so the editor reads this schema.
  if (appliancekey === 'Oven') expect(document.body.textContent).toMatch(/Energy supply/i);
  expect(document.body.textContent).not.toContain('Opening advanced fields');
  expect(document.body.textContent).not.toMatch(/load.?shift|max.?shift|demand.?limit/i);
  // The dryer and the separate fridge or freezer are not in this list: the form says where they are, and opens it.
  const opened = vi.fn();
  window.addEventListener('open-global-settings', opened);
  fireEvent.click(screen.getByRole('button', { name: 'Global Settings' }));
  window.removeEventListener('open-global-settings', opened);
  expect((opened.mock.calls[0]![0] as CustomEvent).detail).toEqual({ field: 'Appliances_has_dryer' });
});

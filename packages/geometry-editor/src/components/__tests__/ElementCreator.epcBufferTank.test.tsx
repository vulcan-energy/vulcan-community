// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { fireEvent, render } from '@testing-library/react';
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

const settle = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 300)); });

// A heat pump's buffer tank, added by its button, goes again by its Remove button, the same way.
it('removes a buffer tank the way it was added', async () => {
  const port = {
    ...canonicalGeometrySchemaPort, getRootSchema: () => epcSchema as never,
    targetSchemaMode: () => 'core' as const, targetRules: () => ({ hemDatabaseProducts: true, constructionBands: true }),
  };
  const element = {
    id: 'hp', type: 'System', name: 'Heat Pump', subcategory: 'HeatSourceWet', coordinates: [{ x: 1, y: 2, z: 0 }],
    extra_json: { HeatSourceWet: { 'Heat Pump': { type: 'HeatPump', product_id: 693000 } } },
  } as unknown as Element;
  const store = createGeometryStore({ defaultDefaultsPath: null, schemaPort: port });
  store.setState({
    elementsById: { hp: element }, elementIds: ['hp'], defaultsLoading: false, targetChoices: { existing: false, choices: [] },
    defaultsJson: { EnergySupply: { 'mains elec': { fuel: 'electricity' } } },
  } as never);
  const { getByRole } = render(
    <GeometryEditorServicePortsProvider schemaPort={port} workspaceResourcePort={unavailableGeometryWorkspaceResourcePort}>
      <GeometryStoreProvider store={store}>
        <ElementCreator selection={{ type: 'element', id: 'hp' } as never} setSelection={vi.fn()} useCard={false}
          inspectorContributions={emptyGeometryInspectorContributions} />
      </GeometryStoreProvider>
    </GeometryEditorServicePortsProvider>,
  );
  await settle();
  const pump = () => (store.getState().elementsById.hp!.extra_json as { HeatSourceWet: Record<string, Record<string, unknown>> }).HeatSourceWet['Heat Pump']!;
  fireEvent.click(getByRole('button', { name: 'Add buffer tank' }));
  await settle();
  expect(pump().BufferTank).toEqual({});
  fireEvent.click(getByRole('button', { name: 'Remove buffer tank' }));
  await settle();
  expect(pump()).toEqual({ type: 'HeatPump', product_id: 693000 });
  expect(getByRole('button', { name: 'Add buffer tank' })).toBeTruthy();
});

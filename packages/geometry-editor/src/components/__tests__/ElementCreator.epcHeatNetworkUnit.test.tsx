// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { fireEvent, render, within } from '@testing-library/react';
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

// A new build's heat interface unit, as the assessor enters it: the Heat network answer alone hides the unit's
// Energy supply (the network gives it) and writes the object the network's product is picked into; No takes the
// object off again, so the supply asks for a named one and nothing from Yes is kept or saved.
it('a heat interface unit takes the network supply on Yes and a named one on No, and saves as it shows', async () => {
  const port = {
    ...canonicalGeometrySchemaPort, getRootSchema: () => epcSchema as never,
    targetSchemaMode: () => 'core' as const, targetRules: () => ({ hemDatabaseProducts: true, constructionBands: true }),
  };
  const element = {
    id: 'u', type: 'System', name: 'Heat unit', subcategory: 'HeatSourceWet', coordinates: [{ x: 1, y: 2, z: 0 }],
    extra_json: { HeatSourceWet: { 'Heat unit': { type: 'HIU' } } },
  } as unknown as Element;
  const store = createGeometryStore({ defaultDefaultsPath: null, schemaPort: port });
  store.setState({
    elementsById: { u: element }, elementIds: ['u'], defaultsLoading: false, targetChoices: { existing: false, choices: [] },
    defaultsJson: { EnergySupply: { 'mains elec': { fuel: 'electricity' }, 'mains gas': { fuel: 'mains_gas' } } },
  } as never);
  const { container } = render(
    <GeometryEditorServicePortsProvider schemaPort={port} workspaceResourcePort={unavailableGeometryWorkspaceResourcePort}>
      <GeometryStoreProvider store={store}>
        <ElementCreator selection={{ type: 'element', id: 'u' } as never} setSelection={vi.fn()} useCard={false}
          inspectorContributions={emptyGeometryInspectorContributions} />
      </GeometryStoreProvider>
    </GeometryEditorServicePortsProvider>,
  );
  await settle();
  const row = (key: string) => container.querySelector<HTMLElement>(`[data-field-key="${key}"]`);
  const unit = () => (store.getState().elementsById.u!.extra_json as { HeatSourceWet: Record<string, Record<string, unknown>> }).HeatSourceWet['Heat unit']!;

  // 1. A new unit shows its Energy supply, and asks whether it is on a heat network.
  expect(row('EnergySupply')).not.toBeNull();
  // 2. Yes: the supply field goes at once, and the row holds the network supply for its product.
  fireEvent.click(within(row('is_heat_network')!).getByRole('button', { name: 'Yes' }));
  await settle();
  expect(row('EnergySupply')).toBeNull();
  expect(unit()).toMatchObject({ is_heat_network: true, EnergySupply: {} });
  // 3. The network's product, as its picker writes it, stays through another edit.
  act(() => store.getState().updateElement('u', { extra_json: { HeatSourceWet: { 'Heat unit': { ...unit(), EnergySupply: { product_id: 210008 } } } } } as never));
  await settle();
  expect(unit().EnergySupply).toEqual({ product_id: 210008 });
  // 4. No: the supply field is back and empty, and no network object is left.
  fireEvent.click(within(row('is_heat_network')!).getByRole('button', { name: 'No' }));
  await settle();
  expect(row('EnergySupply')).not.toBeNull();
  expect(unit()).toEqual({ type: 'HIU', is_heat_network: false });
  // 5. Saved and opened again, the unit is as it shows.
  const csv = store.getState().generateCSV({ allowUnresolvedMigration: true });
  const reopened = createGeometryStore({ defaultDefaultsPath: null, schemaPort: port });
  reopened.getState().loadFromCSV(csv);
  const opened = Object.values(reopened.getState().elementsById).find((candidate) => candidate.name === 'Heat unit')!;
  expect((opened.extra_json as { HeatSourceWet: Record<string, unknown> }).HeatSourceWet['Heat unit']).toEqual({ type: 'HIU', is_heat_network: false });
});

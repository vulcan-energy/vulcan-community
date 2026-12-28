// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import '@testing-library/jest-dom/vitest';
import { act, cleanup, fireEvent, render, waitFor, within } from '@testing-library/react';
import React from 'react';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import coreSchema from '../../../../../data/schemas/core-input.schema.json';
import fhsSchema from '../../../../../data/schemas/input_fhs.schema.json';
import { GeometryEditorServicePortsProvider } from '../../../../geometry-editor-host/src/editorServicePorts';
import { unavailableGeometryWorkspaceResourcePort } from '../../../../geometry-editor-host/src/workspaceResourcePort';
import { canonicalGeometrySchemaPort, configureGeometrySchemaAssetSource, resetGeometrySchemaAssetsForTests } from '../../lib/geometrySchemaPort';
import { createGeometryStore, GeometryStoreProvider } from '../../stores/geometryStore';
import { AdvancedFieldsEditor } from '../AdvancedFieldsEditor';
import { ElementCreator } from '../ElementCreator';
import { emptyGeometryInspectorContributions } from '../../../../geometry-editor-host/src/inspectorContributions';
import type { Element } from '../../geometry/types';

beforeAll(async () => {
  configureGeometrySchemaAssetSource({ loadText: async (mode) => JSON.stringify(mode === 'fhs' ? fhsSchema : coreSchema) });
  await Promise.all([canonicalGeometrySchemaPort.preload('core'), canonicalGeometrySchemaPort.preload('fhs')]);
});
afterAll(() => resetGeometrySchemaAssetsForTests());
afterEach(() => cleanup());

const EMISSIONS = 'Emissions Factor kgCO2e/kWh';
const OUT_OF_SCOPE = 'Emissions Factor kgCO2e/kWh including out-of-scope emissions';
const PRIMARY = 'Primary Energy Factor kWh/kWh delivered';

function Harness({ initial, onChange }: { initial: Record<string, unknown>; onChange: (data: Record<string, unknown>) => void }) {
  const [data, setData] = React.useState<Record<string, unknown>>(initial);
  return (
    <AdvancedFieldsEditor elementType="System" subtype="HeatSourceWet" currentData={data as never} collapsible={false} useFHSSchema
      onChange={(next) => {
        const record = next as unknown as Record<string, unknown>;
        onChange(record);
        setData(record);
      }} />
  );
}

/** The HEM:FHS system form of one heat source `plant`. */
function renderPlant(plant: Record<string, unknown>) {
  const onChange = vi.fn();
  const store = createGeometryStore({ defaultDefaultsPath: null });
  // The model's supplies, as the defaults give them: a supply field lists them (not a heat network's).
  store.setState({ defaultsJson: { EnergySupply: { 'mains elec': { fuel: 'electricity' }, 'mains gas': { fuel: 'mains_gas' } } } } as never);
  const utils = render(
    <GeometryEditorServicePortsProvider schemaPort={canonicalGeometrySchemaPort} workspaceResourcePort={unavailableGeometryWorkspaceResourcePort}>
      <GeometryStoreProvider store={store}>
        <Harness initial={{ type: 'System', extra_json: { HeatSourceWet: { hp: plant } } }} onChange={onChange} />
      </GeometryStoreProvider>
    </GeometryEditorServicePortsProvider>,
  );
  return { onChange, ...utils };
}

const row = (container: HTMLElement, key: string) => container.querySelector<HTMLElement>(`[data-field-key="${CSS.escape(key)}"]`);
const label = (node: HTMLElement) => node.children[0]?.children[0]?.children[0]?.textContent?.trim() ?? '';

const heatPump = (fields: Record<string, unknown>) => ({
  type: 'HeatPump', EnergySupply: 'mains elec', backup_ctrl_type: 'None', sink_type: 'Water', ...fields,
});

describe('a heat network supply on HEM:FHS', () => {
  it('shows a heat pump on a heat network the three factors the network declares, each with its unit', () => {
    const { container } = renderPlant(heatPump({ source_type: 'HeatNetwork' }));
    expect([EMISSIONS, OUT_OF_SCOPE, PRIMARY].map((key) => label(row(container, key)!))).toEqual([
      'Heat network CO₂ emission factor',
      'Heat network CO₂ emission factor including out-of-scope emissions',
      'Heat network primary energy factor',
    ]);
    expect(row(container, EMISSIONS)!.textContent).toContain('kgCO₂e/kWh');
    expect(row(container, OUT_OF_SCOPE)!.textContent).toContain('kgCO₂e/kWh');
    expect(row(container, PRIMARY)!.textContent).toContain('kWh/kWh');
    // No text box for the supply as a whole, and no field for its name or export.
    for (const key of ['EnergySupply_heat_network', 'factor', 'name', 'is_export_capable']) expect(row(container, key)).toBeNull();
  });

  it('stores a factor typed under the supply, in HEM\'s words', async () => {
    const { container, onChange } = renderPlant(heatPump({ source_type: 'HeatNetwork' }));
    fireEvent.change(within(row(container, EMISSIONS)!).getByRole('textbox'), { target: { value: '0.12' } });
    await waitFor(() => expect(onChange).toHaveBeenCalled());
    const stored = onChange.mock.calls.at(-1)![0] as { extra_json: { HeatSourceWet: { hp: Record<string, unknown> } } };
    expect(stored.extra_json.HeatSourceWet.hp.EnergySupply_heat_network).toEqual({ factor: { [EMISSIONS]: 0.12 } });
  });

  it('shows no factors on a heat pump with another source', () => {
    const { container } = renderPlant(heatPump({ source_type: 'OutsideAir' }));
    expect(row(container, EMISSIONS)).toBeNull();
  });

  it('treats a heat interface unit from a preset that stored "not a heat network" as one', () => {
    const { container } = renderPlant({ type: 'HIU', is_heat_network: false, EnergySupply: 'mains elec', power_max: 20, HIU_daily_loss: 0.8 });
    expect([EMISSIONS, OUT_OF_SCOPE, PRIMARY].every((key) => row(container, key))).toBe(true);
    expect(row(container, 'is_heat_network')).toBeNull();
  });

  it('keeps the fuel of a communal boiler that is the heat network', () => {
    const { container } = renderPlant({ type: 'Boiler', is_heat_network: true, heat_network_type: 'communal', EnergySupply: 'mains gas' });
    expect(row(container, EMISSIONS)).toBeNull();
    expect(row(container, 'EnergySupply')).not.toBeNull();
    expect(row(container, 'is_heat_network')).not.toBeNull();
  });

  it('shows a heat interface unit the factors of its supply, its network type, and no heat network checkbox', () => {
    const { container } = renderPlant({ type: 'HIU', power_max: 20, HIU_daily_loss: 0.8 });
    expect([EMISSIONS, OUT_OF_SCOPE, PRIMARY].every((key) => row(container, key))).toBe(true);
    expect(row(container, 'heat_network_type')).not.toBeNull();
    // A heat interface unit takes its heat from a heat network: the choice is fixed.
    expect(row(container, 'is_heat_network')).toBeNull();
    expect(row(container, 'EnergySupply')).toBeNull();
  });
});

// The converter names a blank factor at its field (E_HEAT_NETWORK_FACTOR): the run waits for it, and
// the form says what to enter under the field.
it('shows the live check\'s message for a blank factor under its field', async () => {
  const system = {
    id: 's1', type: 'System', name: 'Heat pump', zoneId: 'z1', floorId: 'ground', subcategory: 'HeatSourceWet',
    coordinates: [{ x: 0, y: 0, z: 0 }], extra_json: { HeatSourceWet: { hp: heatPump({ source_type: 'HeatNetwork' }) } },
  } as unknown as Element;
  const store = createGeometryStore({ defaultDefaultsPath: null, schemaPort: canonicalGeometrySchemaPort });
  store.setState({
    zones: [{ id: 'z1', name: 'Zone 1', floorArea: 80, height: 2.5 }], floors: [{ id: 'ground', name: 'Ground', zIndex: 0 }],
    elementsById: { s1: system }, elementIds: ['s1'], defaultsLoading: false,
  } as never);
  const message = "Heat pump 'hp' has no heat network primary energy factor. Enter the value that the heat network declares.";
  act(() => store.setState({ targetValidation: { hemVersion: 'v', items: [{
    code: 'E_HEAT_NETWORK_FACTOR', path: '/HeatSourceWet/hp/EnergySupply_heat_network/factor/Primary Energy Factor kWh~1kWh delivered', message, source: 'build',
  }] } } as never));
  const { container } = render(
    <GeometryEditorServicePortsProvider schemaPort={canonicalGeometrySchemaPort} workspaceResourcePort={unavailableGeometryWorkspaceResourcePort}>
      <GeometryStoreProvider store={store}>
        <ElementCreator selection={{ type: 'element', id: 's1' } as never} setSelection={vi.fn()} useCard={false}
          inspectorContributions={emptyGeometryInspectorContributions} />
      </GeometryStoreProvider>
    </GeometryEditorServicePortsProvider>,
  );
  await waitFor(() => expect(row(container, PRIMARY)?.textContent).toContain(message), { timeout: 5000 });
  expect(row(container, EMISSIONS)?.textContent).not.toContain('has no heat network');
});

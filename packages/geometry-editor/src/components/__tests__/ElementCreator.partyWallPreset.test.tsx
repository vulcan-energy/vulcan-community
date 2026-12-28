// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * A party wall with no whole-wall U-value of its own takes the fabric preset's, on a target whose
 * schema takes one (a9): the field shows it as its placeholder, with the preset's default tag.
 */
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterAll, afterEach, beforeAll, expect, it, vi } from 'vitest';
import coreSchema from '../../../../../data/schemas/core-input.schema.json';
import fhsSchema from '../../../../../data/schemas/input_fhs.schema.json';
import { canonicalGeometrySchemaPort, configureGeometrySchemaAssetSource, resetGeometrySchemaAssetsForTests } from '../../lib/geometrySchemaPort';
import { GeometryEditorServicePortsProvider } from '../../../../geometry-editor-host/src/editorServicePorts';
import { unavailableGeometryWorkspaceResourcePort } from '../../../../geometry-editor-host/src/workspaceResourcePort';
import { emptyGeometryInspectorContributions } from '../../../../geometry-editor-host/src/inspectorContributions';
import { createGeometryStore, GeometryStoreProvider } from '../../stores/geometryStore';
import type { Element } from '../../geometry/types';
import { ElementCreator } from '../ElementCreator';
import { UndoToast } from '../UndoToast';
import { builtInFabricPresets } from '../../lib/fabricPreset';
import { registerFakeFabricPresets } from '../../lib/__tests__/fakeFabricPresets';

registerFakeFabricPresets();

/** The a7 FHS schema with a9's party wall whole-wall U-value. */
function withWholeWallU(schema: unknown): unknown {
  const copy = JSON.parse(JSON.stringify(schema));
  const visit = (node: unknown): void => {
    if (Array.isArray(node)) return node.forEach(visit);
    if (!node || typeof node !== 'object') return;
    const record = node as Record<string, unknown>;
    const type = (record.if as { properties?: { type?: { const?: unknown } } } | undefined)?.properties?.type?.const;
    if (type === 'BuildingElementPartyWall') {
      const then = record.then as { properties: Record<string, unknown> };
      then.properties.u_value_whole_wall = { type: 'number', minimum: 0, maximum: 10 };
    }
    Object.values(record).forEach(visit);
  };
  visit(copy);
  return copy;
}

beforeAll(async () => {
  configureGeometrySchemaAssetSource({ loadText: async (mode) => JSON.stringify(mode === 'fhs' ? withWholeWallU(fhsSchema) : coreSchema) });
  await Promise.all([canonicalGeometrySchemaPort.preload('core'), canonicalGeometrySchemaPort.preload('fhs')]);
  await import('../AdvancedFieldsEditor');
});
afterAll(() => resetGeometrySchemaAssetsForTests());
afterEach(() => cleanup());

function open(extra: Record<string, unknown>, fabricPreset: unknown = builtInFabricPresets().find((preset) => preset.name === 'AD L 2026 limiting values')!) {
  const party = { id: 'e', zoneId: 'z', floorId: '0', type: 'BuildingElementPartyWall', name: 'Party wall', pitch: 90, orientation360: 270,
    width: 5, height: 2.4, area: 12, coordinates: [{ x: 0, y: 0, z: 0 }, { x: 0, y: 5, z: 0 }], extra_json: extra } as unknown as Element;
  const store = createGeometryStore({ defaultDefaultsPath: null, schemaPort: canonicalGeometrySchemaPort });
  store.setState({
    elementsById: { e: party }, elementIds: ['e'], defaultsLoading: false,
    zones: [{ id: 'z', name: 'Zone', floorArea: 30, height: 2.4 }],
    fabricPreset,
  } as never);
  render(
    <GeometryEditorServicePortsProvider schemaPort={canonicalGeometrySchemaPort} workspaceResourcePort={unavailableGeometryWorkspaceResourcePort}>
      <GeometryStoreProvider store={store}>
        <UndoToast />
        <ElementCreator selection={{ type: 'element', id: 'e' } as never} setSelection={vi.fn()} useCard={false}
          inspectorContributions={emptyGeometryInspectorContributions} />
      </GeometryStoreProvider>
    </GeometryEditorServicePortsProvider>,
  );
  return store;
}

it('shows the preset whole-wall U-value on a blank party wall, with its tag', async () => {
  open({ party_wall_cavity_type: 'filled_sealed' });
  const input = await screen.findByRole('textbox', { name: 'Whole-wall U-value' }, { timeout: 10_000 });
  expect(input).toHaveAttribute('placeholder', '0.2');
  expect(screen.getByRole('button', { name: 'from AD L 2026 limiting values' })).toBeInTheDocument();
});

it('offers the preset value back on a party wall with its own whole-wall U-value', async () => {
  open({ party_wall_cavity_type: 'filled_sealed', u_value_whole_wall: 0.5 });
  const input = await screen.findByRole('textbox', { name: 'Whole-wall U-value' }, { timeout: 10_000 });
  await waitFor(() => expect(input).toHaveValue('0.5'));
  expect(screen.queryByRole('button', { name: 'from AD L 2026 limiting values' })).not.toBeInTheDocument();
  expect(screen.getByRole('button', { name: /Whole-wall U-value: use AD L 2026 limiting values, 0.2/ })).toBeInTheDocument();
});

it('shows the wall as the store holds it after its own value moves into a new preset', async () => {
  open({ party_wall_cavity_type: 'filled_sealed', u_value_whole_wall: 0.5 });
  const input = await screen.findByRole('textbox', { name: 'Whole-wall U-value' }, { timeout: 10_000 });
  await waitFor(() => expect(input).toHaveValue('0.5'));
  fireEvent.click(screen.getByRole('button', { name: /^Preset: / }));
  fireEvent.click(screen.getByRole('menuitem', { name: 'Save as preset…' }));
  const name = screen.getByRole('textbox', { name: 'Name of the new preset' });
  fireEvent.change(name, { target: { value: 'Filled party wall' } });
  fireEvent.keyDown(name, { key: 'Enter' });
  await waitFor(() => expect(screen.getByRole('textbox', { name: 'Whole-wall U-value' })).toHaveValue(''));
  expect(screen.getByRole('textbox', { name: 'Whole-wall U-value' })).toHaveAttribute('placeholder', '0.5');
});

it('shows the preset cavity type on a blank party wall, and asks for the lining that cavity takes', async () => {
  open({}, { name: 'Plot 7', family: 'fhs', version: 3, values: { party_wall: { party_wall_cavity_type: 'unfilled_unsealed' } } });
  expect(await screen.findByRole('button', { name: 'from Plot 7' }, { timeout: 10_000 })).toBeInTheDocument();
  expect(screen.getAllByText(/party wall lining type/i).length).toBeGreaterThan(0);
});

it('offers the preset cavity type back on a party wall with its own', async () => {
  open({ party_wall_cavity_type: 'solid' }, { name: 'Plot 7', family: 'fhs', version: 3, values: { party_wall: { party_wall_cavity_type: 'filled_sealed' } } });
  fireEvent.click(await screen.findByRole('button', { name: /Party wall cavity type: use Plot 7, Filled, sealed/ }, { timeout: 10_000 }));
  await waitFor(() => expect(screen.getByRole('button', { name: 'from Plot 7' })).toBeInTheDocument());
});

it('shows the preset lining with the preset cavity, each from the preset', async () => {
  open({}, { name: 'Plot 7', family: 'fhs', version: 3, values: { party_wall: { party_wall_cavity_type: 'unfilled_unsealed', party_wall_lining_type: 'dry_lined' } } });
  await waitFor(() => expect(screen.getAllByRole('button', { name: 'from Plot 7' })).toHaveLength(2), { timeout: 10_000 });
  expect(screen.getAllByRole('option', { name: 'Dry lined' }).length).toBeGreaterThan(1);
});

it('shows a lining the wall states while its cavity takes none, so the assessor can clear it', async () => {
  open({ party_wall_lining_type: 'dry_lined' }, { name: 'Plot 7', family: 'fhs', version: 3, values: { party_wall: { party_wall_cavity_type: 'solid' } } });
  expect(await screen.findByRole('button', { name: 'from Plot 7' }, { timeout: 10_000 })).toBeInTheDocument();
  expect(screen.getAllByText(/party wall lining type/i).length).toBeGreaterThan(0);
});

it('saves a party wall as a preset without its defined cavity resistance, which stays the wall\'s own', async () => {
  const store = open({ party_wall_cavity_type: 'defined_resistance', thermal_resistance_cavity: 0.3, u_value_whole_wall: 0.5 });
  await screen.findByRole('textbox', { name: 'Whole-wall U-value' }, { timeout: 10_000 });
  fireEvent.click(screen.getByRole('button', { name: /^Preset: / }));
  fireEvent.click(screen.getByRole('menuitem', { name: 'Save as preset…' }));
  const name = screen.getByRole('textbox', { name: 'Name of the new preset' });
  fireEvent.change(name, { target: { value: 'Defined party wall' } });
  fireEvent.keyDown(name, { key: 'Enter' });
  await waitFor(() => expect(store.getState().fabricPreset?.presets?.some((entry) => entry.name === 'Defined party wall')).toBe(true));
  const made = store.getState().fabricPreset!.presets!.find((entry) => entry.name === 'Defined party wall')!;
  expect(made.values).toEqual({ u_value_whole_wall: 0.5 });
  expect(store.getState().elementsById.e!.extra_json).toMatchObject({ party_wall_cavity_type: 'defined_resistance', thermal_resistance_cavity: 0.3 });
  expect(store.getState().elementsById.e!.extra_json).not.toHaveProperty('u_value_whole_wall');
});

it('says on update which of the wall\'s own values the preset cannot hold, and keeps them on the wall', async () => {
  const store = open(
    { party_wall_cavity_type: 'defined_resistance', thermal_resistance_cavity: 0.3, u_value_whole_wall: 0.5 },
    { name: 'Plot 7', family: 'fhs', version: 3, values: { party_wall: { u_value_whole_wall: 0.2 } } },
  );
  await screen.findByRole('textbox', { name: 'Whole-wall U-value' }, { timeout: 10_000 });
  fireEvent.click(screen.getByRole('button', { name: /^Preset: / }));
  fireEvent.click(screen.getByRole('menuitem', { name: /^↻ Update Plot 7/ }));
  const toast = () => document.querySelector('.undo-toast') as HTMLElement;
  await waitFor(() => expect(toast()).not.toBeNull());
  fireEvent.click(within(toast()).getByRole('button', { name: 'Update' }));
  await waitFor(() => expect(store.getState().fabricPreset?.values.party_wall).toEqual({ u_value_whole_wall: 0.5 }));
  expect(toast()).toHaveTextContent('Updated Plot 7 from Party wall. Party wall keeps its own party wall cavity type: a preset cannot hold it.');
  expect(store.getState().elementsById.e!.extra_json).toMatchObject({ party_wall_cavity_type: 'defined_resistance', thermal_resistance_cavity: 0.3 });
});

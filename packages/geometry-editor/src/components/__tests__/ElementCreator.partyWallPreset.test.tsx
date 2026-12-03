// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * A party wall with no whole-wall U-value of its own takes the fabric preset's, on a target whose
 * schema takes one (a9): the field shows it as its placeholder, with the preset's default tag.
 */
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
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

function open(extra: Record<string, unknown>) {
  const party = { id: 'e', zoneId: 'z', floorId: '0', type: 'BuildingElementPartyWall', name: 'Party wall', pitch: 90, orientation360: 270,
    width: 5, height: 2.4, area: 12, coordinates: [{ x: 0, y: 0, z: 0 }, { x: 0, y: 5, z: 0 }], extra_json: extra } as unknown as Element;
  const store = createGeometryStore({ defaultDefaultsPath: null, schemaPort: canonicalGeometrySchemaPort });
  store.setState({
    elementsById: { e: party }, elementIds: ['e'], defaultsLoading: false,
    zones: [{ id: 'z', name: 'Zone', floorArea: 30, height: 2.4 }], zoneIds: ['z'],
    fabricPreset: builtInFabricPresets().find((preset) => preset.name === 'AD L 2026 limiting values')!,
  } as never);
  render(
    <GeometryEditorServicePortsProvider schemaPort={canonicalGeometrySchemaPort} workspaceResourcePort={unavailableGeometryWorkspaceResourcePort}>
      <GeometryStoreProvider store={store}>
        <ElementCreator selection={{ type: 'element', id: 'e' } as never} setSelection={vi.fn()} useCard={false}
          inspectorContributions={emptyGeometryInspectorContributions} />
      </GeometryStoreProvider>
    </GeometryEditorServicePortsProvider>,
  );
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

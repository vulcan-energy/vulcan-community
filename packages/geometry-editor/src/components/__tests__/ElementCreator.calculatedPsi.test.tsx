// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

/** A calculated ψ in the bridge's form: rounded, named as calculated, and stored with every digit. */
import { act, cleanup, configure, fireEvent, render, screen, waitFor } from '@testing-library/react';
import React from 'react';
import { afterAll, afterEach, beforeAll, expect, it } from 'vitest';
import coreSchema from '../../../../../data/schemas/core-input.schema.json';
import fhsSchema from '../../../../../data/schemas/input_fhs.schema.json';

import { canonicalGeometrySchemaPort, configureGeometrySchemaAssetSource, resetGeometrySchemaAssetsForTests } from '../../lib/geometrySchemaPort';
import { GeometryEditorServicePortsProvider } from '../../../../geometry-editor-host/src/editorServicePorts';
import { unavailableGeometryWorkspaceResourcePort } from '../../../../geometry-editor-host/src/workspaceResourcePort';
import { defineGeometryInspectorContributions } from '../../../../geometry-editor-host/src/inspectorContributions';
import { createGeometryStore, GeometryStoreProvider, useGeometryStore } from '../../stores/geometryStore';
import type { GeometryDetailedJunctionSolverProps } from '../../../../geometry-editor-host/src/inspectorContributions';
import { JUNCTION_METHOD_VERSION } from '../../geometry/thermalBridge/calculatedPsi';
import { ElementCreator } from '../ElementCreator';

beforeAll(async () => {
  // The first render of the element panel takes 1-3 s on a loaded machine; the default wait is 1 s.
  configure({ asyncUtilTimeout: 10_000 });
  configureGeometrySchemaAssetSource({ loadText: async (mode) => JSON.stringify(mode === 'fhs' ? fhsSchema : coreSchema) });
  await Promise.all([canonicalGeometrySchemaPort.preload('core'), canonicalGeometrySchemaPort.preload('fhs')]);
  // ElementCreator lazy-loads these two. Loading them here keeps the cold import out of the
  // first findBy's 1 s wait, which a loaded machine can exceed.
  await Promise.all([import('../AdvancedFieldsEditor'), import('../AssemblyLayers')]);
});
afterAll(() => resetGeometrySchemaAssetsForTests());
afterEach(() => cleanup());


const PSI = -0.0014552003164731708;
let adopt: GeometryDetailedJunctionSolverProps['onAdoptPsi'];
const contributions = defineGeometryInspectorContributions({
  detailedJunctionSolver: { id: 'test', Control: (props: GeometryDetailedJunctionSolverProps) => { adopt = props.onAdoptPsi; return null; } },
} as never);

function Panel() {
  const selection = useGeometryStore((s) => s.selection);
  const setSelection = useGeometryStore((s) => s.setSelection);
  return <ElementCreator selection={selection as never} setSelection={setSelection as never} useCard={false} inspectorContributions={contributions} />;
}

const open = (psi: number, solver?: object, junction: object = { junction_type: 'E5' }) => {
  const store = createGeometryStore({ defaultDefaultsPath: null, schemaPort: canonicalGeometrySchemaPort });
  const bridge = { id: 'tb', type: 'ThermalBridgeLinear', name: 'TB', zoneId: 'z', floorId: '0', length: 4, linear_thermal_transmittance: psi, _v: 1,
    coordinates: [{ x: 0, y: 0, z: 0 }, { x: 4, y: 0, z: 0 }], extra_json: { ...junction, ...(solver ? { thermal_bridge_solver: solver } : {}) } };
  store.setState({ elementsById: { tb: bridge, party: { id: 'party', type: 'BuildingElementPartyWall', name: 'Party', zoneId: 'z', _v: 1 } }, elementIds: ['tb', 'party'], defaultsLoading: false, zones: [{ id: 'z', name: 'Zone', floorArea: 20, height: 2.4 }], selection: { type: 'element', id: 'tb' } } as never);
  render(
    <GeometryEditorServicePortsProvider schemaPort={canonicalGeometrySchemaPort} workspaceResourcePort={unavailableGeometryWorkspaceResourcePort}>
      <GeometryStoreProvider store={store}><Panel /></GeometryStoreProvider>
    </GeometryEditorServicePortsProvider>,
  );
  return { store, stored: () => (store.getState().elementsById.tb as { linear_thermal_transmittance: number }).linear_thermal_transmittance };
};
const field = () => screen.findByRole('textbox', { name: /Linear thermal transmittance/ });

it('shows a calculated ψ rounded, says so, keeps every digit through a blur, and gives the default back', async () => {
  const { stored } = open(PSI, { psi_w_per_m_k: PSI, method_version: JUNCTION_METHOD_VERSION });
  const input = await field();
  await waitFor(() => expect(input).toHaveValue('-0.0015'));
  expect(screen.getByText('from the junction calculation')).toBeInTheDocument();
  fireEvent.focus(input);
  fireEvent.blur(input);
  act(() => adopt!(PSI));
  expect(input).toHaveValue('-0.0015');
  fireEvent.blur(input);
  expect(stored()).toBe(PSI);
  fireEvent.click(screen.getByRole('button', { name: /use default/ }));
  await waitFor(() => expect(stored()).toBe(0.32));
  expect(screen.queryByText('from the junction calculation')).toBeNull();
  expect(screen.getByText('default · Table 3.7')).toBeInTheDocument();
});

it('shows a typed ψ as it was typed, with no word of a calculation', async () => {
  const { stored } = open(PSI, { psi_w_per_m_k: PSI, method_version: JUNCTION_METHOD_VERSION });
  const input = await field();
  fireEvent.change(input, { target: { value: '0.12345' } });
  fireEvent.blur(input);
  await waitFor(() => expect(stored()).toBe(0.12345));
  await waitFor(() => expect(screen.queryByText('from the junction calculation')).toBeNull());
  expect(input).toHaveValue('0.12345');
  // An empty field has a way back to the default too.
  fireEvent.change(input, { target: { value: '' } });
  fireEvent.blur(input);
  await waitFor(() => expect(stored()).toBe(''));
  expect(screen.getByRole('button', { name: /use default/ })).toBeInTheDocument();
});

it('offers to divide by the number of homes only for a ψ that can hold the whole junction', async () => {
  const shared = { junction_type: 'E18', thermal_bridge_source: { host_wall_b_id: 'party' } };
  open(0.05, { psi_w_per_m_k: 0.05, method_version: JUNCTION_METHOD_VERSION }, shared);
  await field();
  expect(screen.getByRole('button', { name: /use default/ })).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: /divide by/ })).toBeNull();
  cleanup();
  // The release of 22 December 2026 wrote the whole ψ to each home.
  open(0.05, { psi_w_per_m_k: 0.05, method_version: JUNCTION_METHOD_VERSION - 1 }, shared);
  expect(await screen.findByRole('button', { name: /divide by/ })).toBeInTheDocument();
});

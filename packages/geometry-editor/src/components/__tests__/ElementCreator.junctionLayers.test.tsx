// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

/** The junction window's Assembly action: the element it names opens with its layers in view, whatever its kind. */
import { act, cleanup, configure, render, waitFor } from '@testing-library/react';
import React from 'react';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import coreSchema from '../../../../../data/schemas/core-input.schema.json';
import fhsSchema from '../../../../../data/schemas/input_fhs.schema.json';

const library = vi.hoisted(() => {
  const material = (id: string, name: string, lambda: number) =>
    ({ id, name, shortName: name, lambda_W_mK: lambda, density_kg_m3: 500, specific_heat_J_kg_K: 1500 });
  return {
    materialsById: new Map([['insulation', material('insulation', 'Insulation', 0.04)], ['brick', material('brick', 'Brick', 0.77)]]),
    cavityResistanceByType: new Map(),
    cavityRows: [],
    examples: [],
    materialCategories: [],
  };
});
vi.mock('../../lib/assemblyLibrary', () => ({ loadBundledAssemblyLibrary: vi.fn(async () => library), upsertUserAssembly: vi.fn() }));

import { canonicalGeometrySchemaPort, configureGeometrySchemaAssetSource, resetGeometrySchemaAssetsForTests } from '../../lib/geometrySchemaPort';
import { GeometryEditorServicePortsProvider } from '../../../../geometry-editor-host/src/editorServicePorts';
import { unavailableGeometryWorkspaceResourcePort } from '../../../../geometry-editor-host/src/workspaceResourcePort';
import { defineGeometryInspectorContributions } from '../../../../geometry-editor-host/src/inspectorContributions';
import { createGeometryStore, GeometryStoreProvider, useGeometryStore } from '../../stores/geometryStore';
import type { GeometryDetailedJunctionSolverProps } from '../../../../geometry-editor-host/src/inspectorContributions';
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


let openHost: GeometryDetailedJunctionSolverProps['onHostReadinessAction'];
const contributions = defineGeometryInspectorContributions({
  detailedJunctionSolver: { id: 'test', Control: (props: GeometryDetailedJunctionSolverProps) => { openHost = props.onHostReadinessAction; return null; } },
} as never);
const ring = [[0, 0], [4, 0], [4, 5], [0, 5]].map(([x, y]) => ({ x: x!, y: y!, z: 0 }));
const line = [{ x: 0, y: 0, z: 0 }, { x: 4, y: 0, z: 0 }];
const hosts: Record<string, object> = {
  'a wall': { type: 'BuildingElementOpaque', pitch: 90, coordinates: line, width: 4, height: 2.4 },
  'a roof': { type: 'BuildingElementOpaque', pitch: 0, coordinates: ring, base_height: 2.4 },
  'a ground floor': { type: 'BuildingElementGround', pitch: 180, coordinates: ring, floor_type: 'Slab_no_edge_insulation', perimeter: 18, total_area: 20 },
  'an internal floor': { type: 'BuildingElementAdjacentConditionedSpace', pitch: 180, coordinates: ring },
  'a floor over an unheated space': { type: 'BuildingElementAdjacentUnconditionedSpace_Simple', pitch: 180, coordinates: ring },
  'a party wall': { type: 'BuildingElementPartyWall', pitch: 90, coordinates: line, width: 4, height: 2.4, party_wall_cavity_type: 'solid' },
};

function Panel() {
  const selection = useGeometryStore((s) => s.selection);
  const setSelection = useGeometryStore((s) => s.setSelection);
  return <ElementCreator selection={selection as never} setSelection={setSelection as never} useCard={false} inspectorContributions={contributions} />;
}

describe('the junction window sends the assessor to the layers', () => {
  for (const [kind, host] of Object.entries(hosts)) {
    it(`of ${kind}`, async () => {
      const scroll = vi.fn();
      window.HTMLElement.prototype.scrollIntoView = scroll;
      const store = createGeometryStore({ defaultDefaultsPath: null, schemaPort: canonicalGeometrySchemaPort });
      const bridge = { id: 'tb', type: 'ThermalBridgeLinear', name: 'TB', zoneId: 'z', floorId: '0', length: 4, linear_thermal_transmittance: 0.1, coordinates: line, extra_json: { junction_type: 'E5' } };
      store.setState({
        elementsById: { tb: bridge, host: { id: 'host', name: 'Host', zoneId: 'z', floorId: '0', orientation360: 180, area: 20, extra_json: { u_value: 0.2 }, ...host } },
        elementIds: ['tb', 'host'], defaultsLoading: false, zones: [{ id: 'z', name: 'Zone', floorArea: 20, height: 2.4 }], selection: { type: 'element', id: 'tb' },
      } as never);
      render(
        <GeometryEditorServicePortsProvider schemaPort={canonicalGeometrySchemaPort} workspaceResourcePort={unavailableGeometryWorkspaceResourcePort}>
          <GeometryStoreProvider store={store}><Panel /></GeometryStoreProvider>
        </GeometryEditorServicePortsProvider>,
      );
      await waitFor(() => expect(openHost).toBeTruthy());
      act(() => openHost!({ elementId: 'host', kind: 'assembly_calculator' }));
      await waitFor(() => expect(scroll).toHaveBeenCalled());
      expect(store.getState().selection).toEqual({ type: 'element', id: 'host' });
      expect(scroll.mock.instances.at(-1)).toHaveTextContent('Layers');
      expect(scroll.mock.instances.at(-1)).toBe(document.querySelector('[data-assembly-layers]'));
    });
  }
});

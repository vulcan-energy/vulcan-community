// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only
// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import coreSchema from '../../../../../data/schemas/core-input.schema.json';
import epcSchema from '../../../../../data/schemas/hem_epc_orchestrator_input.schema.json';
import { GeometryEditorServicePortsProvider } from '../../../../geometry-editor-host/src/editorServicePorts';
import type { GeometrySchemaPort } from '../../../../geometry-editor-host/src/schemaPort';
import { unavailableGeometryWorkspaceResourcePort } from '../../../../geometry-editor-host/src/workspaceResourcePort';
import type { Element } from '../../geometry/types';
import { validateElementCore } from '../../geometry/validation/validateElement';
import { canonicalGeometrySchemaPort } from '../../lib/geometrySchemaPort';
import { __setSchemaObjectForTests } from '../../lib/schemaCache';
import { createGeometryStore, GeometryStoreProvider } from '../../stores/geometryStore';
import { AdvancedFieldsEditor } from '../AdvancedFieldsEditor';

afterEach(() => { cleanup(); __setSchemaObjectForTests(null as never); });

function portOf(schema: unknown, targetRules: Record<string, unknown> = {}): GeometrySchemaPort {
  __setSchemaObjectForTests(schema as never);
  return { ...canonicalGeometrySchemaPort, targetSchemaMode: () => 'core', targetRules: () => targetRules };
}

function type(port: GeometrySchemaPort, floorType: 'Suspended_floor' | 'Unheated_basement', label: RegExp, text: string) {
  const store = createGeometryStore({ defaultDefaultsPath: null, schemaPort: port });
  render(
    <GeometryStoreProvider store={store}>
      <GeometryEditorServicePortsProvider schemaPort={port} workspaceResourcePort={unavailableGeometryWorkspaceResourcePort}>
        <AdvancedFieldsEditor elementType="BuildingElementGround" subtype={floorType} currentData={{ floor_type: floorType }} onChange={vi.fn()}
          useFHSSchema={false} workspaceResourcePort={unavailableGeometryWorkspaceResourcePort} focusFieldKey="u_value" focusFieldVersion={1} />
      </GeometryEditorServicePortsProvider>
    </GeometryStoreProvider>,
  );
  fireEvent.change(screen.getByRole('textbox', { name: label }), { target: { value: text } });
}

// The Core and HEM:EPC schemas take only more than 0 below the void; the converter sends them 1e-12 for a 0.
describe.each([
  ['HEM Core', coreSchema, {}],
  ['HEM:EPC', epcSchema, { modelProfile: 'epc' }],
  ['HEM:EPC with the field hidden', epcSchema, { modelProfile: 'epc', constructionBands: true, hiddenFields: { BuildingElementGround: ['thermal_resist_insul'] } }],
])('a suspended floor over bare ground on %s', (_name, schema, rules) => {
  const issues = (thermal_resist_insul: number) => {
    const floor = { id: 'f', name: 'Floor', zoneId: 'z', type: 'BuildingElementGround', floor_type: 'Suspended_floor',
      coordinates: [], extra_json: { floor_type: 'Suspended_floor', thermal_resist_insul } } as unknown as Element;
    return validateElementCore(floor, { schemaPort: portOf(schema, rules), elementsById: { f: floor } }).issues
      .filter((issue) => issue.fieldKey === 'thermal_resist_insul');
  };

  it('saves no insulation below the void, and still refuses less than 0', () => {
    expect(issues(0)).toEqual([]);
    expect(issues(-1)).toHaveLength(1);
  });
});

// The form marked such a pipe as an error, and Save took it.
it.each([[true, 'primary', [4, 51]], [true, 'distribution', []], [false, 'primary', []]])('refuses a pipe diameter outside 5 to 50 mm at Save on a primary pipe of an existing building only (%s, %s)', (constructionBands, pipework_type, refused) => {
  const port = portOf(epcSchema, { modelProfile: 'epc', constructionBands });
  const isRefused = (external_diameter_mm: number) => {
    const pipe = { id: 'p', name: 'Pipe', zoneId: 'z', type: 'WaterPipework', pipework_type, length: 2, coordinates: [{ x: 0, y: 0, z: 0 }, { x: 2, y: 0, z: 0 }],
      extra_json: { external_diameter_mm, internal_diameter_mm: 5 } } as unknown as Element;
    return validateElementCore(pipe, { schemaPort: port, elementsById: { p: pipe } }).issues.some(({ message }) => message.endsWith('Enter the external diameter from 5 to 50 mm for an existing building.'));
  };
  expect([4, 5, 22, 50, 51].filter(isRefused)).toEqual(refused);
});

describe('a field the form takes 0 in', () => {
  it.each([
    ['insulation below the void', coreSchema, {}, 'Suspended_floor', /Void base insulation thermal resistance/],
    ['basement walls of an existing building', epcSchema, { constructionBands: true }, 'Unheated_basement', /Basement wall height above ground/],
  ] as const)('takes a typed 0 for the %s, and refuses less than 0', (_name, schema, rules, floorType, label) => {
    type(portOf(schema, rules), floorType, label, '0');
    expect(screen.queryByText(/Enter a value of/)).toBeNull();
    cleanup();
    type(portOf(schema, rules), floorType, label, '-1');
    expect(screen.getByText(/Enter a value of/)).toBeTruthy();
  });
});

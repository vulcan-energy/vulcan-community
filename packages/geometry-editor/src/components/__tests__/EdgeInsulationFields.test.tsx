// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { fireEvent, render, screen, within } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { GeometryEditorServicePortsProvider } from '../../../../geometry-editor-host/src/editorServicePorts';
import { unavailableGeometryWorkspaceResourcePort } from '../../../../geometry-editor-host/src/workspaceResourcePort';
import { canonicalGeometrySchemaPort } from '../../lib/geometrySchemaPort';
import { createGeometryStore, GeometryStoreProvider } from '../../stores/geometryStore';
import { EdgeInsulationFields } from '../EdgeInsulationFields';
import { registerFakeFabricPresets } from '../../lib/__tests__/fakeFabricPresets';

// The converter's catalogue gives XPS its conductivity.
registerFakeFabricPresets();

const root = { $defs: { WallInsulationMaterial: { enum: ['mineral wool', 'EPS', 'XPS'] } } };

function renderExisting(value: unknown, elementKey = 'floor', existing = true) {
  const onChange = vi.fn();
  const port = { ...canonicalGeometrySchemaPort, getRootSchema: () => root as never, targetRules: () => ({ constructionBands: existing }) };
  const store = createGeometryStore({ defaultDefaultsPath: null, schemaPort: port });
  store.setState({ complianceSettings: { IsExistingBuilding: existing } } as never);
  const ui = (next: unknown, key: string) => (
    <GeometryEditorServicePortsProvider schemaPort={port} workspaceResourcePort={unavailableGeometryWorkspaceResourcePort}>
      <GeometryStoreProvider store={store}>
        <EdgeInsulationFields value={next} onChange={onChange} elementType="BuildingElementGround" elementKey={key} />
      </GeometryStoreProvider>
    </GeometryEditorServicePortsProvider>
  );
  const { rerender } = render(ui(value, elementKey));
  return Object.assign(onChange, { show: (next: unknown, key: string) => rerender(ui(next, key)) });
}

const pressed = (name: string) => within(screen.getByRole('group', { name: 'Edge insulation from' }))
  .getByRole('button', { name }).getAttribute('aria-pressed');

it('takes thickness and material on an existing building by default, with the defaults as placeholders', () => {
  const onChange = renderExisting(null);
  const method = screen.getByRole('group', { name: 'Edge insulation from' });
  expect(within(method).getByRole('button', { name: 'Thickness and material' })).toHaveAttribute('aria-pressed', 'true');
  expect(screen.getAllByPlaceholderText('0.025')).toHaveLength(2);
  expect(screen.getByPlaceholderText('0.26')).toBeInTheDocument();
  expect(screen.queryByLabelText(/^Edge thermal resistance/)).not.toBeInTheDocument();
  // The material list is the schema's.
  const material = screen.getAllByLabelText('Material')[1]! as HTMLSelectElement;
  expect([...material.options].map((option) => option.textContent)).toEqual(['Mineral wool', 'Mineral wool', 'EPS', 'XPS']);
  // Each blank that takes a default says so once, as the tag; no note repeats it.
  expect(screen.queryByText(/\(default\)|Leave blank for the default/)).toBeNull();
  // Thickness (×2), depth and material on the vertical segment; thickness and material on the horizontal.
  expect(screen.getAllByText('default')).toHaveLength(5);
  fireEvent.change(screen.getAllByPlaceholderText('0.025')[1]!, { target: { value: '0.05' } });
  fireEvent.change(material, { target: { value: 'EPS' } });
  expect(onChange).toHaveBeenLastCalledWith([{ type: 'vertical', thickness: 0.05, material: 'EPS' }]);
  // Conductivity is detail, under More.
  expect(screen.queryByLabelText(/^Thermal conductivity/)).not.toBeInTheDocument();
  expect(screen.getAllByText('More')).toHaveLength(2);
});

it('shows the conductivity XPS takes by default', () => {
  renderExisting([{ type: 'vertical', material: 'XPS' }]);
  const more = screen.getAllByText('More')[1]!.closest('details')!;
  more.open = true;
  fireEvent(more, new Event('toggle'));
  expect(screen.getByPlaceholderText('0.036')).toBeInTheDocument();
});

it('shows the stated method, and switching clears the other method in one change', () => {
  const onChange = renderExisting([{ type: 'vertical', depth: 0.3, thickness: 0.05, material: 'EPS' }]);
  fireEvent.click(screen.getByRole('button', { name: 'Resistance' }));
  expect(onChange).toHaveBeenLastCalledWith([{ type: 'vertical', depth: 0.3 }]);
  expect(screen.getAllByLabelText(/^Edge thermal resistance/)).toHaveLength(2);
  expect(screen.queryByPlaceholderText('0.025')).not.toBeInTheDocument();
});

it('stays on Resistance while the resistance is cleared to retype it, and holds the method per floor', () => {
  const onChange = renderExisting([{ type: 'vertical', depth: 0.3, edge_thermal_resistance: 1.2 }]);
  fireEvent.change(screen.getAllByLabelText(/^Edge thermal resistance/)[1]!, { target: { value: '' } });
  expect(onChange).toHaveBeenLastCalledWith([{ type: 'vertical', depth: 0.3 }]);
  onChange.show([{ type: 'vertical', depth: 0.3 }], 'floor');
  expect(pressed('Resistance')).toBe('true');
  expect(screen.getAllByLabelText(/^Edge thermal resistance/)).toHaveLength(2);
  // Another floor stating neither method starts on its own default.
  onChange.show(null, 'other floor');
  expect(pressed('Thickness and material')).toBe('true');
});

it('takes resistance, width or depth and thickness on a new build', () => {
  const onChange = renderExisting([{ type: 'vertical', depth: 0.3, edge_thermal_resistance: 1.2 }], 'floor', false);
  expect(screen.queryByRole('group', { name: 'Edge insulation from' })).not.toBeInTheDocument();
  // The floor calculation needs the thickness to take off the ground it replaces.
  const thickness = screen.getAllByLabelText(/^Thickness/);
  expect(thickness).toHaveLength(2);
  fireEvent.change(thickness[1]!, { target: { value: '0.05' } });
  expect(onChange).toHaveBeenLastCalledWith([{ type: 'vertical', edge_thermal_resistance: 1.2, depth: 0.3, thickness: 0.05 }]);
  expect(screen.queryByLabelText(/^Material/)).not.toBeInTheDocument();
});

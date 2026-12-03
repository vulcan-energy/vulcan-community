// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { fireEvent, render, screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { GeometryEditorServicePortsProvider } from '../../../../geometry-editor-host/src/editorServicePorts';
import { unavailableGeometryWorkspaceResourcePort } from '../../../../geometry-editor-host/src/workspaceResourcePort';
import { canonicalGeometrySchemaPort } from '../../lib/geometrySchemaPort';
import { FancoilTestDataFields } from '../FancoilTestDataFields';

const renderFields = (value: unknown) => {
  const onChange = vi.fn();
  render(
    <GeometryEditorServicePortsProvider schemaPort={canonicalGeometrySchemaPort} workspaceResourcePort={unavailableGeometryWorkspaceResourcePort}>
      <FancoilTestDataFields value={value} onChange={onChange} elementType="WetEmitter" />
    </GeometryEditorServicePortsProvider>,
  );
  return onChange;
};

// A new test point or fan power starts blank and stays blank until typed: no made-up 1 K, 0 kW or 1 W.
it('adds a blank test point and fan power, and a cleared field stays blank', () => {
  const onChange = renderFields(undefined);
  fireEvent.click(screen.getByRole('button', { name: 'Add test point' }));
  expect(onChange).toHaveBeenLastCalledWith({ fan_speed_data: [{ temperature_diff: null, power_output: [] }], fan_power_W: [] });
  fireEvent.click(screen.getByRole('button', { name: 'Add fan power step' }));
  expect(onChange).toHaveBeenLastCalledWith({ fan_speed_data: [{ temperature_diff: null, power_output: [] }], fan_power_W: [null] });
  const [temperature, , fanPower] = [...document.querySelectorAll('input')];
  expect([temperature!.value, fanPower!.value]).toEqual(['', '']);
  fireEvent.change(fanPower!, { target: { value: '12' } });
  expect(onChange).toHaveBeenLastCalledWith(expect.objectContaining({ fan_power_W: [12] }));
  fireEvent.change(fanPower!, { target: { value: '' } });
  expect(onChange).toHaveBeenLastCalledWith(expect.objectContaining({ fan_power_W: [null] }));
  fireEvent.change(temperature!, { target: { value: '' } });
  expect(onChange).toHaveBeenLastCalledWith(expect.objectContaining({ fan_speed_data: [{ temperature_diff: null, power_output: [] }] }));
});

it('removes the last test point, back to no test data', () => {
  const onChange = renderFields({ fan_speed_data: [{ temperature_diff: 10, power_output: [1] }], fan_power_W: [10] });
  const [removePoint, removePower] = screen.getAllByRole('button', { name: 'Remove' });
  fireEvent.click(removePoint!);
  expect(onChange).toHaveBeenLastCalledWith({ fan_speed_data: [], fan_power_W: [10] });
  fireEvent.click(removePower!);
  expect(onChange).toHaveBeenLastCalledWith({ fan_speed_data: [], fan_power_W: [] });
});

// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import React from 'react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { Cylinder, ThermometerSnowflake } from 'lucide';
import { createGeometryStore, GeometryStoreProvider } from '../../stores/geometryStore';
import type { System } from '../../geometry/types';
import { getPointElementIconNode } from '../../lib/pointElementIconSpec';
import { DhwStorageHeatSourcePicker } from '../DhwStorageHeatSourcePicker';

afterEach(cleanup);

it('adds named heaters without replacing custom data and removes only the requested heater', () => {
  const extraJson = { _system_source: 'custom', HotWaterSource: { 'Imported tank': {
    type: 'StorageTank', volume: 200, HeatSource: { 'HP/one.~': { type: 'HeatPump_HWOnly', power_max: 7, test_data: { M: { cop_dhw: 3.2 } } }, 'custom backup': { type: 'ImmersionHeater', power: 2 } },
  } } };
  const system: System = { id: 'dhw', name: 'Cylinder', type: 'System', subcategory: 'HotWaterSource',
    parent_element: null, coordinates: [{ x: 0, y: 0, z: 0 }], extra_json: extraJson };
  const onPatch = vi.fn();
  const store = createGeometryStore();
  function Harness() {
    const [extra, setExtra] = React.useState<Record<string, unknown>>(extraJson);
    return <GeometryStoreProvider store={store}>
      <DhwStorageHeatSourcePicker elementsById={{ dhw: system }} systemElement={{ ...system, extra_json: extra }}
        onPatchExtraJson={(patch) => { const next = patch(extra); onPatch(next); setExtra(next); }} />
    </GeometryStoreProvider>;
  }
  render(<Harness />);
  expect(onPatch).not.toHaveBeenCalled();
  const add = () => { fireEvent.change(screen.getByRole('combobox'), { target: { value: '__dhw_immersion__' } }); fireEvent.click(screen.getByRole('button', { name: 'Add' })); };
  add(); add();
  const next = onPatch.mock.lastCall![0];
  expect(next._system_source).toBe('custom');
  expect(next.HotWaterSource['Imported tank'].volume).toBe(200);
  expect(next.HotWaterSource['Imported tank'].HeatSource).toMatchObject({ ...extraJson.HotWaterSource['Imported tank'].HeatSource, immersion: { power: 3 }, immersion_2: { power: 3 } });
  fireEvent.click(screen.getByRole('button', { name: 'Remove heater custom backup' }));
  expect(onPatch.mock.lastCall![0].HotWaterSource['Imported tank'].HeatSource['custom backup']).toBeUndefined();
  expect(onPatch.mock.lastCall![0].HotWaterSource['Imported tank'].HeatSource['HP/one.~']).toEqual(extraJson.HotWaterSource['Imported tank'].HeatSource['HP/one.~']);
  fireEvent.click(screen.getByRole('button', { name: 'Add profile L' }));
  expect(onPatch.mock.lastCall![0].HotWaterSource['Imported tank'].HeatSource['HP/one.~'].test_data.L).toEqual({});
  fireEvent.click(screen.getByRole('button', { name: 'Remove profile L' }));
  expect(onPatch.mock.lastCall![0].HotWaterSource['Imported tank'].HeatSource['HP/one.~'].test_data).toEqual({ M: { cop_dhw: 3.2 } });
});

it('uses the existing cylinder and heat-pump icons for the new presets', () => {
  const system = { type: 'System', subcategory: 'HeatSourceWet' } as System;
  expect(getPointElementIconNode({ ...system, system_preset: 'hwo_heat_pump_cylinder' })).toEqual(Cylinder);
  expect(getPointElementIconNode({ ...system, system_preset: 'exhaust_air_mev_heat_pump' })).toEqual(ThermometerSnowflake);
});

it('leaves a coil\'s upper flow limit and positions blank for the HEM:EPC defaults, and states them otherwise', () => {
  const tank: System = { id: 'dhw', name: 'Cylinder', type: 'System', subcategory: 'HotWaterSource', parent_element: null,
    coordinates: [{ x: 0, y: 0, z: 0 }], extra_json: { HotWaterSource: { cyl: { type: 'StorageTank', volume: 150 } } } };
  const hp: System = { ...tank, id: 'hp', name: 'Heat pump', subcategory: 'HeatSourceWet', extra_json: { HeatSourceWet: { hp: { type: 'HeatPump' } } } };
  const added = (epc: boolean) => {
    const onPatch = vi.fn();
    render(<GeometryStoreProvider store={createGeometryStore()}>
      <DhwStorageHeatSourcePicker elementsById={{ dhw: tank, hp }} systemElement={tank} epcDefaulted={epc}
        onPatchExtraJson={(patch) => onPatch(patch(tank.extra_json as Record<string, unknown>))} />
    </GeometryStoreProvider>);
    fireEvent.change(screen.getByRole('combobox'), { target: { value: 'wet:hp' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add' }));
    cleanup();
    return onPatch.mock.lastCall![0].HotWaterSource.cyl.HeatSource.linked_heat_source;
  };
  expect(added(true)).toEqual({ type: 'HeatSourceWet', name: 'hp' });
  expect(added(false)).toEqual({ type: 'HeatSourceWet', name: 'hp', temp_flow_limit_upper: 65, heater_position: 0.1, thermostat_position: 0.33 });
});

it('leaves an immersion heater\'s positions blank for the HEM:EPC defaults, and states them otherwise', () => {
  const tank: System = { id: 'dhw', name: 'Cylinder', type: 'System', subcategory: 'HotWaterSource', parent_element: null,
    coordinates: [{ x: 0, y: 0, z: 0 }], extra_json: { HotWaterSource: { cyl: { type: 'StorageTank', volume: 150 } } } };
  const added = (epc: boolean) => {
    const onPatch = vi.fn();
    render(<GeometryStoreProvider store={createGeometryStore()}>
      <DhwStorageHeatSourcePicker elementsById={{ dhw: tank }} systemElement={tank} epcDefaulted={epc}
        onPatchExtraJson={(patch) => onPatch(patch(tank.extra_json as Record<string, unknown>))} />
    </GeometryStoreProvider>);
    fireEvent.change(screen.getByRole('combobox'), { target: { value: '__dhw_immersion__' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add' }));
    cleanup();
    return onPatch.mock.lastCall![0].HotWaterSource.cyl.HeatSource.immersion;
  };
  expect(added(true)).toEqual({ type: 'ImmersionHeater', power: 3, EnergySupply: 'mains elec' });
  expect(added(false)).toEqual({ type: 'ImmersionHeater', power: 3, EnergySupply: 'mains elec', heater_position: 0.1, thermostat_position: 0.33 });
});

it('reads "Heated by": a coil names its heat source as a link to it, and a tank with no heater asks for one', () => {
  const tank: System = { id: 'dhw', name: 'Cylinder', type: 'System', subcategory: 'HotWaterSource', parent_element: null,
    coordinates: [{ x: 0, y: 0, z: 0 }], extra_json: { HotWaterSource: { cyl: { type: 'StorageTank', volume: 150, HeatSource: { coil: { type: 'HeatSourceWet', name: 'hp' } } } } } };
  const hp: System = { ...tank, id: 'hp', name: 'Heat Pump', subcategory: 'HeatSourceWet', extra_json: { HeatSourceWet: { hp: { type: 'HeatPump' } } } };
  const store = createGeometryStore();
  render(<GeometryStoreProvider store={store}>
    <DhwStorageHeatSourcePicker elementsById={{ dhw: tank, hp }} systemElement={tank} onPatchExtraJson={() => {}} />
  </GeometryStoreProvider>);
  expect(screen.getByText('Heated by')).toBeTruthy();
  expect(screen.getByRole('button', { name: 'Heat Pump' }).parentElement!.textContent).toBe('Coil from Heat Pump');
  fireEvent.click(screen.getByRole('button', { name: 'Heat Pump' }));
  expect(store.getState().selection).toEqual({ type: 'element', id: 'hp' });
  expect(screen.queryByRole('alert')).toBeNull();
  cleanup();
  const empty = { ...tank, extra_json: { HotWaterSource: { cyl: { type: 'StorageTank', volume: 150 } } } };
  render(<GeometryStoreProvider store={createGeometryStore()}>
    <DhwStorageHeatSourcePicker elementsById={{ dhw: empty, hp }} systemElement={empty} onPatchExtraJson={() => {}} />
  </GeometryStoreProvider>);
  expect(screen.getByRole('alert').textContent).toBe('Choose what heats the cylinder.');
});

it('offers solar thermal on HEM:EPC only: its collector is a product pick, and its inputs start blank', () => {
  const tank: System = { id: 'dhw', name: 'Cylinder', type: 'System', subcategory: 'HotWaterSource', parent_element: null,
    coordinates: [{ x: 0, y: 0, z: 0 }], extra_json: { HotWaterSource: { cyl: { type: 'StorageTank', volume: 150 } } } };
  const offered = (epc: boolean, onPatch = vi.fn()) => {
    render(<GeometryStoreProvider store={createGeometryStore()}>
      <DhwStorageHeatSourcePicker elementsById={{ dhw: tank }} systemElement={tank} epcDefaulted={epc}
        onPatchExtraJson={(patch) => onPatch(patch(tank.extra_json as Record<string, unknown>))} />
    </GeometryStoreProvider>);
    return screen.queryByRole('option', { name: 'Solar thermal' });
  };
  expect(offered(false)).toBeNull();
  cleanup();
  const onPatch = vi.fn();
  expect(offered(true, onPatch)).toBeTruthy();
  fireEvent.change(screen.getByRole('combobox'), { target: { value: (screen.getByRole('option', { name: 'Solar thermal' }) as HTMLOptionElement).value } });
  fireEvent.click(screen.getByRole('button', { name: 'Add' }));
  expect(onPatch.mock.lastCall![0].HotWaterSource.cyl.HeatSource).toEqual({ solar_thermal: { type: 'SolarThermalSystem', EnergySupply: 'mains elec' } });
  expect(screen.getByText('Solar thermal')).toBeTruthy();
});

it('gives a HEM:EPC hot-water-only heat pump its supply only, with no profile L, and states the engine inputs otherwise', () => {
  const tank: System = { id: 'dhw', name: 'Cylinder', type: 'System', subcategory: 'HotWaterSource', parent_element: null,
    coordinates: [{ x: 0, y: 0, z: 0 }], extra_json: { HotWaterSource: { cyl: { type: 'StorageTank', volume: 150 } } } };
  const added = (epc: boolean) => {
    const onPatch = vi.fn();
    const store = createGeometryStore();
    const Harness = () => {
      const [extra, setExtra] = React.useState<Record<string, unknown>>(tank.extra_json as Record<string, unknown>);
      return <GeometryStoreProvider store={store}>
        <DhwStorageHeatSourcePicker elementsById={{ dhw: tank }} systemElement={{ ...tank, extra_json: extra }} epcDefaulted={epc}
          onPatchExtraJson={(patch) => { const next = patch(extra); onPatch(next); setExtra(next); }} />
      </GeometryStoreProvider>;
    };
    render(<Harness />);
    fireEvent.change(screen.getByRole('combobox'), { target: { value: '__dhw_hwonly_heat_pump__' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add' }));
    const profile = screen.queryByRole('button', { name: 'Add profile L' });
    cleanup();
    return { heater: onPatch.mock.lastCall![0].HotWaterSource.cyl.HeatSource.hwo_hp, profile };
  };
  const epc = added(true);
  expect(epc.heater).toEqual({ type: 'HeatPump_HWOnly', EnergySupply: 'mains elec' });
  expect(epc.profile).toBeNull();
  const fhs = added(false);
  expect(fhs.heater.test_data.M.cop_dhw).toBe(2.5);
  expect(fhs.profile).not.toBeNull();
});

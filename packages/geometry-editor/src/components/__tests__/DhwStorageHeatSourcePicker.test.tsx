// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import React from 'react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { Cylinder, ThermometerSnowflake } from 'lucide';
import { createGeometryStore, GeometryStoreProvider } from '../../stores/geometryStore';
import type { System } from '../../geometry/types';
import { getPointElementIconNode } from '../../lib/pointElementIconSpec';
import { DhwStorageHeatSourcePicker, HWOHP_FHS_EXAMPLE } from '../DhwStorageHeatSourcePicker';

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
  expect(next.HotWaterSource['Imported tank'].HeatSource).toMatchObject({ ...extraJson.HotWaterSource['Imported tank'].HeatSource, immersion: { type: 'ImmersionHeater' }, immersion_2: { type: 'ImmersionHeater' } });
  fireEvent.click(screen.getByRole('button', { name: 'Remove immersion heater 1' }));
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

it('adds a coil or an immersion heater with only its type, on every target', () => {
  const tank: System = { id: 'dhw', name: 'Cylinder', type: 'System', subcategory: 'HotWaterSource', parent_element: null,
    coordinates: [{ x: 0, y: 0, z: 0 }], extra_json: { HotWaterSource: { cyl: { type: 'StorageTank', volume: 150 } } } };
  const hp: System = { ...tank, id: 'hp', name: 'Heat pump', subcategory: 'HeatSourceWet', extra_json: { HeatSourceWet: { hp: { type: 'HeatPump' } } } };
  const added = (epc: boolean, choice: string) => {
    const onPatch = vi.fn();
    render(<GeometryStoreProvider store={createGeometryStore()}>
      <DhwStorageHeatSourcePicker elementsById={{ dhw: tank, hp }} systemElement={tank} epcDefaulted={epc}
        onPatchExtraJson={(patch) => onPatch(patch(tank.extra_json as Record<string, unknown>))} />
    </GeometryStoreProvider>);
    fireEvent.change(screen.getByRole('combobox'), { target: { value: choice } });
    fireEvent.click(screen.getByRole('button', { name: 'Add' }));
    cleanup();
    return Object.values(onPatch.mock.lastCall![0].HotWaterSource.cyl.HeatSource)[0];
  };
  // HEM:EPC fills the positions and a heat pump coil's flow limit with their defaults; HEM:FHS asks
  // for the heater position on its field. The converter fills the only electricity supply.
  for (const epc of [true, false]) {
    expect(added(epc, 'wet:hp')).toEqual({ type: 'HeatSourceWet', name: 'hp' });
    expect(added(epc, '__dhw_immersion__')).toEqual({ type: 'ImmersionHeater' });
  }
});

it('reads "Heated by": a coil names its heat source as a link to it, and a tank with no heater leaves the asking to the run\'s check', () => {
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
  // A system is selected as the Elements list selects it, and it is the one selected.
  expect(store.getState()).toMatchObject({ selection: { type: 'global', id: 'hp' }, selectedElementIds: ['hp'] });
  expect(screen.queryByRole('alert')).toBeNull();
  cleanup();
  const empty = { ...tank, extra_json: { HotWaterSource: { cyl: { type: 'StorageTank', volume: 150 } } } };
  render(<GeometryStoreProvider store={createGeometryStore()}>
    <DhwStorageHeatSourcePicker elementsById={{ dhw: empty, hp }} systemElement={empty} onPatchExtraJson={() => {}} />
  </GeometryStoreProvider>);
  // One source for the red line and the count of run blockers: the check's message goes under this row.
  expect(screen.queryByRole('alert')).toBeNull();
  expect(screen.getByText('Heated by').closest('[data-field-key]')!.getAttribute('data-field-key')).toBe('HeatSource');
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
  expect(onPatch.mock.lastCall![0].HotWaterSource.cyl.HeatSource).toEqual({ solar_thermal: { type: 'SolarThermalSystem' } });
  expect(screen.getByText('Solar thermal')).toBeTruthy();
});

it('adds a hot-water-only heat pump with only its type; on HEM:FHS the assessor can fill the HEM:FHS example values', () => {
  const tank: System = { id: 'dhw', name: 'Cylinder', type: 'System', subcategory: 'HotWaterSource', parent_element: null,
    coordinates: [{ x: 0, y: 0, z: 0 }], extra_json: { HotWaterSource: { cyl: { type: 'StorageTank', volume: 150 } } } };
  const onPatch = vi.fn();
  const store = createGeometryStore();
  const Harness = ({ epc }: { epc: boolean }) => {
    const [extra, setExtra] = React.useState<Record<string, unknown>>(tank.extra_json as Record<string, unknown>);
    return <GeometryStoreProvider store={store}>
      <DhwStorageHeatSourcePicker elementsById={{ dhw: tank }} systemElement={{ ...tank, extra_json: extra }} epcDefaulted={epc}
        onPatchExtraJson={(patch) => { const next = patch(extra); onPatch(next); setExtra(next); }} />
    </GeometryStoreProvider>;
  };
  const cylinder = () => onPatch.mock.lastCall![0].HotWaterSource.cyl;
  const example = { name: 'Use the HEM:FHS example values' };
  for (const epc of [true, false]) {
    render(<Harness epc={epc} />);
    fireEvent.change(screen.getByRole('combobox'), { target: { value: '__dhw_hwonly_heat_pump__' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add' }));
    expect(cylinder().HeatSource.hwo_hp).toEqual({ type: 'HeatPump_HWOnly' });
    // The cylinder takes no heat exchanger surface area Vulcan made up: HEM:FHS asks for it.
    expect(cylinder().heat_exchanger_surface_area).toBeUndefined();
    expect(screen.queryByRole('button', example)).toBe(epc ? null : screen.getByRole('button', example));
    expect(screen.queryByRole('button', { name: 'Add profile L' }) === null).toBe(epc);
    if (!epc) {
      fireEvent.click(screen.getByRole('button', example));
      expect(cylinder().HeatSource.hwo_hp).toEqual({ type: 'HeatPump_HWOnly', ...HWOHP_FHS_EXAMPLE });
      expect(cylinder().HeatSource.hwo_hp.EnergySupply).toBeUndefined();
    }
    cleanup();
  }
});

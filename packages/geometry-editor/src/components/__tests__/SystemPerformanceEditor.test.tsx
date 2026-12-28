// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only
import '@testing-library/jest-dom/vitest';
import React from 'react';
import { cleanup, fireEvent, render, screen, within, waitFor } from '@testing-library/react';
import { afterAll, afterEach, beforeAll, expect, it, vi } from 'vitest';
import { resolveFieldPresentation } from '../../lib/fieldPresentation';
import core from '../../../../../data/schemas/core-input.schema.json';
import fhs from '../../../../../data/schemas/input_fhs.schema.json';
import { canonicalGeometrySchemaPort, configureGeometrySchemaAssetSource, resetGeometrySchemaAssetsForTests } from '../../lib/geometrySchemaPort';
import { GeometryEditorServicePortsProvider } from '../../../../geometry-editor-host/src/editorServicePorts';
import { unavailableGeometryWorkspaceResourcePort } from '../../../../geometry-editor-host/src/workspaceResourcePort';
import { createGeometryStore, GeometryStoreProvider } from '../../stores/geometryStore';
import { AdvancedFieldsEditor, SystemModelContext } from '../AdvancedFieldsEditor';
import type { Element } from '../../geometry/types';
import { DirectAdvancedFields } from '../DirectAdvancedFields';
import { readRecord } from '../../lib/jsonTypes';
import { resolveIssueTarget } from '../../lib/issueTarget';
import { FieldIssueMessages } from '../FieldIssueMessages';

beforeAll(async () => {
  configureGeometrySchemaAssetSource({ loadText: async (mode) => JSON.stringify(mode === 'fhs' ? fhs : core) });
  await Promise.all([canonicalGeometrySchemaPort.preload('core'), canonicalGeometrySchemaPort.preload('fhs')]);
});
afterAll(resetGeometrySchemaAssetsForTests);
afterEach(cleanup);

const initial = { HotWaterSource: { 'hw cylinder': { type: 'StorageTank', volume: 200, daily_losses: 1.3, heat_exchanger_surface_area: 1, ColdWaterSource: 'mains water', HeatSource: {
  'HP/one.~': { type: 'HeatPump_HWOnly', power_max: 5, tank_volume_declared: 100, daily_losses_declared: 1.05, heat_exchanger_surface_area_declared: 1.5, in_use_factor_mismatch: .6, EnergySupply: 'mains elec', heater_position: .1, thermostat_position: .33,
    test_data: { M: { cop_dhw: 2.5, energy_input_measured: 2.338, hw_tapping_prof_daily_total: 5.845, hw_vessel_loss_daily: 2, power_standby: .02 } } },
} } }, _system_source: 'custom' };

/** The row of a field by its own name: a heater's row key is its whole path. */
const rowsOf = (container: HTMLElement, key: string) => [...container.querySelectorAll<HTMLElement>('[data-field-key]')].filter((row) => row.dataset.fieldKey!.split('/').at(-1) === key);

function mount(mode: boolean, preset = false) {
  const onChange = vi.fn();
  const store = createGeometryStore({ defaultDefaultsPath: null });
  const resources = preset ? { ...unavailableGeometryWorkspaceResourcePort, availability: 'available' as const, readText: async () => JSON.stringify(initial) } : unavailableGeometryWorkspaceResourcePort;
  function Harness() {
    const [data, setData] = React.useState({ id: 'tank', type: 'System' as const, subcategory: 'HotWaterSource' as const, system_preset: preset ? 'hwo' : undefined, extra_json: initial });
    return <AdvancedFieldsEditor elementType="System" subtype="HotWaterSource" workspaceResourcePort={resources} currentData={data} useFHSSchema={mode} collapsible={false} onChange={(next) => { onChange(next); setData(next as typeof data); }} />;
  }
  const result = render(<GeometryEditorServicePortsProvider schemaPort={canonicalGeometrySchemaPort} workspaceResourcePort={resources}><GeometryStoreProvider store={store}><Harness /></GeometryStoreProvider></GeometryEditorServicePortsProvider>);
  return { ...result, onChange };
}

it.each([true, false])('edits heater performance and keeps explicit profile/immersion removals (FHS=%s)', async (mode) => {
  const { container, onChange } = mount(mode);
  const input = (key: string) => within(rowsOf(container, key)[0]!).getByRole('textbox');
  expect(rowsOf(container, 'power_max')[0]).toHaveTextContent('kW');
  fireEvent.change(input('power_max'), { target: { value: '' } });
  expect(rowsOf(container, 'power_max')[0]).toHaveTextContent('Required, no default');
  fireEvent.change(input('power_max'), { target: { value: '5' } });
  fireEvent.change(input('cop_dhw'), { target: { value: '3.1' } });
  await waitFor(() => expect(onChange.mock.lastCall?.[0].extra_json.HotWaterSource['hw cylinder'].HeatSource['HP/one.~'].test_data.M.cop_dhw).toBe(3.1));
  fireEvent.click(screen.getByRole('button', { name: 'Add profile L' }));
  expect(rowsOf(container, 'cop_dhw')).toHaveLength(2);
  fireEvent.click(screen.getByRole('button', { name: 'Remove profile L' }));
  fireEvent.change(screen.getByRole('combobox', { name: 'Heater to add to hw cylinder' }), { target: { value: '__dhw_immersion__' } });
  fireEvent.click(screen.getByRole('button', { name: 'Add' }));
  // A new heater's power is blank: the target's default shows, or the field asks for it. Vulcan writes none.
  expect(input('power')).toHaveValue('');
  fireEvent.click(screen.getByRole('button', { name: 'Remove immersion heater' }));
  fireEvent.change(input('volume'), { target: { value: '210' } });
  const saved = onChange.mock.lastCall![0].extra_json;
  const heaters = saved.HotWaterSource['hw cylinder'].HeatSource;
  expect(Object.keys(heaters)).toEqual(['HP/one.~']);
  expect(heaters['HP/one.~'].test_data).toEqual({ M: { ...initial.HotWaterSource['hw cylinder'].HeatSource['HP/one.~'].test_data.M, cop_dhw: 3.1 } });
  const document = createGeometryStore({ defaultDefaultsPath: null });
  document.getState().addElement({ type: 'System', name: 'Cylinder', subcategory: 'HotWaterSource', parent_element: null, coordinates: [{ x: 0, y: 0, z: 0 }], extra_json: saved });
  const restored = createGeometryStore({ defaultDefaultsPath: null });
  restored.getState().loadFromCSV(document.getState().generateCSV());
  expect(Object.values(restored.getState().elementsById).find((element) => element.type === 'System')?.extra_json).toEqual({ ...saved, _name_auto_sync: false });
});

it('collapses large test tables and edits, removes and resets only test data', () => {
  const point = { test_letter: 'A', cop: 3, temp_test: -7 };
  const original = { HeatSourceWet: { 'HP.with/dots': { test_data_EN14825: Array.from({ length: 4 }, () => ({ ...point })), power_standby: .02 } } };
  const schema = {
    type: 'object', properties: {
      test_data_EN14825: {
        type: 'array', items: {
          type: 'object', required: ['cop', 'temp_test'], properties: {
            cop: { type: 'number', exclusiveMinimum: 0 },
            temp_test: { type: 'number', minimum: -273.15 },
          },
        },
      },
    },
  };
  const onChange = vi.fn();
  const store = createGeometryStore();
  function Harness() {
    const [data, setData] = React.useState(original);
    return <DirectAdvancedFields schema={{ properties: { HeatSourceWet: { properties: { 'HP.with/dots': schema } } } }} data={data} config={{ elementType: 'System', systemSampleMode: true, systemSampleBaselineExtraJson: original, schemaPort: canonicalGeometrySchemaPort }} layout={{ type: 'Control', scope: '#/properties/HeatSourceWet/properties/HP.with~1dots/properties/test_data_EN14825', label: 'Performance' }} onDataChange={(next) => { onChange(next); setData(next as typeof original); }} />;
  }
  const { container } = render(<GeometryStoreProvider store={store}><Harness /></GeometryStoreProvider>);
  const details = container.querySelector('details')!;
  expect(details.open).toBe(false);
  details.open = true; fireEvent(details, new Event('toggle'));
  expect(details).not.toHaveTextContent('Use the sample for all test points');
  const inputs = container.querySelectorAll('[data-field-key="temp_test"] input');
  fireEvent.change(inputs[0], { target: { value: '-12.5' } });
  expect(details).toHaveTextContent('Use the sample for all test points');
  expect(onChange.mock.lastCall![0].HeatSourceWet['HP.with/dots'].test_data_EN14825[0].temp_test).toBe(-12.5);
  expect(onChange.mock.lastCall![0].HeatSourceWet['HP.with/dots'].power_standby).toBe(.02);
  const copInput = screen.getByRole('textbox', { name: 'Point 1 · CoP' });
  fireEvent.change(copInput, { target: { value: '0' } });
  expect(copInput).toHaveAttribute('aria-invalid', 'true');
  fireEvent.change(copInput, { target: { value: '.5' } });
  expect(copInput).not.toHaveAttribute('aria-invalid', 'true');
  fireEvent.click(screen.getByRole('button', { name: 'Remove test point 1' }));
  expect(screen.getByRole('textbox', { name: 'Point 1 · CoP' })).toHaveValue('3');
  expect(onChange.mock.lastCall![0].HeatSourceWet['HP.with/dots'].test_data_EN14825).toHaveLength(3);
  fireEvent.click(screen.getByRole('button', { name: 'Performance: use the sample for all test points' }));
  expect(onChange.mock.lastCall![0]).toEqual(original);
  expect(details).not.toHaveTextContent('Use the sample for all test points');
  expect(readRecord(onChange.mock.lastCall![0]).HeatSourceWet).toBeTruthy();
});


it('asks heating controls only in Global Settings, and explains missing, ambiguous and insufficient ventilation', () => {
  const store = createGeometryStore();
  const pump = { HeatSourceWet: { HP: { type: 'HeatPump', source_type: 'ExhaustAirMVHR', test_data_EN14825: [{ air_flow_rate: 100 }] } } };
  const ventilation: Element = { id: 'mvhr', name: 'MVHR', type: 'MechanicalVentilation', vent_type: 'MVHR', parent_element: null, coordinates: [{ x: 0, y: 0, z: 0 }], extra_json: { design_outdoor_air_flow_rate: 80 } };
  const view = (elementsById: Record<string, Element> = {}) => <GeometryStoreProvider store={store}><SystemModelContext extraJson={pump} elementsById={elementsById} /></GeometryStoreProvider>;
  const { rerender } = render(view());
  // One input, one place: the whole-dwelling heating controls are a Global Settings row.
  expect(screen.queryByRole('combobox', { name: 'Heating control type (whole dwelling)' })).toBeNull();
  expect(screen.getByText('Add compatible mechanical ventilation.')).toBeInTheDocument();
  rerender(view({ mvhr: ventilation }));
  expect(screen.getByText(/below the lowest test airflow/)).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'MVHR' }));
  expect(store.getState().selection).toEqual({ type: 'element', id: 'mvhr' });
  rerender(view({ mvhr: ventilation, second: { ...ventilation, id: 'second' } }));
  expect(screen.getByText(/Multiple ventilation units/)).toBeInTheDocument();
});

it('uses heat-pump capacity units rather than unrelated battery capacity metadata', () => {
  const presentation = resolveFieldPresentation({ mode: 'fhs', elementType: 'System', subtype: 'HeatSourceWet', propertyKey: 'capacity', schemaNode: { type: 'number', exclusiveMinimum: 0 } }, canonicalGeometrySchemaPort);
  expect(presentation.unit).toMatchObject({ status: 'resolved', display: 'kW' });
});


it('offers "Use <sample>" and names the sample only on edited fields, through reset, and not on an added immersion', async () => {
  const { container } = mount(true, true);
  const field = (key: string) => rowsOf(container, key)[0]!;
  const useDefault = (key: string) => within(field(key)).queryByRole('button', { name: /: (use Hwo|clear)/i });
  await waitFor(() => expect(field('cop_dhw')).toBeTruthy());
  expect(useDefault('cop_dhw')).toBeNull();
  // The Preset row names the sample once, for all of its values (UI_Conventions §1).
  expect(container).not.toHaveTextContent('from Hwo');
  expect(within(field('cop_dhw')).queryByRole('button', { name: 'default' })).toBeNull();
  fireEvent.change(within(field('cop_dhw')).getByRole('textbox'), { target: { value: '3.1' } });
  await waitFor(() => expect(useDefault('cop_dhw')).toHaveTextContent('Use Hwo: 2.5'));
  expect(useDefault('volume')).toBeNull();
  fireEvent.blur(within(field('cop_dhw')).getByRole('textbox'));
  fireEvent.click(useDefault('cop_dhw')!);
  await waitFor(() => expect(useDefault('cop_dhw')).toBeNull());
  expect(within(field('cop_dhw')).getByRole('textbox')).toHaveValue('2.5');
  fireEvent.change(screen.getByRole('combobox', { name: 'Heater to add to hw cylinder' }), { target: { value: '__dhw_immersion__' } });
  fireEvent.click(screen.getByRole('button', { name: 'Add' }));
  // The added immersion heater holds no power Vulcan made up, so it has nothing to reset.
  await waitFor(() => expect(field('power')).toBeTruthy());
  expect(useDefault('power')).toBeNull();
  expect(useDefault('cop_dhw')).toBeNull();
});

/** The heat pump form on a sample named in the library, with real test points. */
function mountHeatPump(props: Partial<React.ComponentProps<typeof AdvancedFieldsEditor>> = {}) {
  const point = { test_letter: 'A', capacity: 5, cop: 2.7, design_flow_temp: 35, temp_outlet: 34, temp_source: -7, temp_test: -7 };
  const sample = { HeatSourceWet: { hp: {
    type: 'HeatPump', EnergySupply: 'mains elec', source_type: 'OutsideAir', sink_type: 'Water', backup_ctrl_type: 'TopUp', is_heat_network: false, power_standby: 0.008, power_off: 0.007,
    test_data_EN14825: Array.from({ length: 4 }, () => ({ ...point })),
  } } };
  const readText = vi.fn(async (path: string) => (path.endsWith('/hp_large.json') ? JSON.stringify(sample) : Promise.reject(new Error(path))));
  const resources = { ...unavailableGeometryWorkspaceResourcePort, availability: 'available' as const, readText };
  function Harness(over: Partial<React.ComponentProps<typeof AdvancedFieldsEditor>>) {
    const [data, setData] = React.useState({ id: 'pump', name: 'Heat Pump', type: 'System' as const, subcategory: 'HeatSourceWet' as const, system_preset: 'hp_large', extra_json: sample });
    return <AdvancedFieldsEditor elementType="System" subtype="HeatSourceWet" workspaceResourcePort={resources} currentData={data} useFHSSchema collapsible={false} onChange={(next) => setData(next as typeof data)} {...over} />;
  }
  const store = createGeometryStore({ defaultDefaultsPath: null });
  const view = (over: Partial<React.ComponentProps<typeof AdvancedFieldsEditor>>) => <GeometryEditorServicePortsProvider schemaPort={canonicalGeometrySchemaPort} workspaceResourcePort={resources}><GeometryStoreProvider store={store}><Harness {...over} /></GeometryStoreProvider></GeometryEditorServicePortsProvider>;
  const result = render(view(props));
  return { ...result, readText, show: (over: Partial<React.ComponentProps<typeof AdvancedFieldsEditor>>) => result.rerender(view(over)) };
}
const fold = () => screen.getByText('Performance data').closest('details')!;
const openFold = (details: HTMLDetailsElement, open = true) => { details.open = open; fireEvent(details, new Event('toggle')); };

it('names a sample heat pump\'s figures and their sample, stays open while one is typed, and counts the changes', async () => {
  const { container } = mountHeatPump();
  await waitFor(() => expect(fold()).toHaveTextContent('from Hp large'));
  expect(screen.queryByText('More')).toBeNull();
  const field = (key: string) => rowsOf(container, key)[0]!;
  expect(field('source_type')).not.toHaveTextContent('from');
  expect(within(field('source_type')).queryByRole('button', { name: 'default' })).toBeNull();
  openFold(fold());
  // The fold's header names the sample, so no row of it does.
  expect(container.textContent!.match(/from Hp large/g)).toHaveLength(1);
  expect(field('power_standby')).toHaveTextContent('kW');
  const standby = () => within(field('power_standby')).getByRole('textbox');
  fireEvent.change(standby(), { target: { value: '0.02' } });
  expect(fold().open).toBe(true);
  expect(standby()).toHaveValue('0.02');
  await waitFor(() => expect(fold().querySelector('summary')).toHaveTextContent('1 changed from Hp large'));
  expect(fold().open).toBe(true);
  fireEvent.blur(standby());
  fireEvent.click(within(field('power_standby')).getByRole('button', { name: 'Standby power: use Hp large, 0.008 kW' }));
  await waitFor(() => expect(fold().querySelector('summary')).not.toHaveTextContent('changed'));
});

it('opens the performance data and its test table at the figure a message names, with the message above the table', async () => {
  const { show, container } = mountHeatPump();
  await waitFor(() => expect(fold()).toHaveTextContent('from Hp large'));
  const { fieldKey } = resolveIssueTarget('/HeatSourceWet/hp/test_data_EN14825/2/cop', { zones: [], elements: [{ id: 'pump', name: 'Heat Pump', extra_json: { HeatSourceWet: { hp: {} } } }] });
  expect(fieldKey).toBe('test_data_EN14825.2.cop');
  show({ focusFieldKey: fieldKey, focusFieldVersion: 1 });
  const cop = await screen.findByRole('textbox', { name: 'Point 3 · CoP' });
  render(<FieldIssueMessages root={container} issues={[{ message: 'Too high.', fieldKey, variant: 'error' }]} />);
  const message = await within(container).findByText('Too high.');
  expect(message.closest('td')).toBeNull();
  expect(message.closest('[data-table-with-messages]')).toContainElement(cop);
  expect(message.compareDocumentPosition(cop) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(cop).toHaveAttribute('data-field-issue', 'error');
});

it('marks the closed fold that holds a fault, the inner of two, until the field with its message shows', async () => {
  const { container } = mountHeatPump();
  await waitFor(() => expect(fold()).toHaveTextContent('from Hp large'));
  // This sample leaves required figures out, so the fold opens by itself: the assessor closes it.
  openFold(fold(), false);
  const issues = [{ message: 'Not this fold.', fieldKey: 'volume', variant: 'error' as const }];
  const cop = { message: 'Too high.', fieldKey: 'test_data_EN14825.2.cop', variant: 'error' as const };
  const watts = { message: 'In watts.', fieldKey: 'power_standby', variant: 'warning' as const };
  const messages = render(<FieldIssueMessages root={container} issues={issues} />);
  const marks = () => [...container.querySelectorAll('summary .validation-indicator')].map((mark) => [mark.closest('details'), mark.getAttribute('data-variant'), mark.getAttribute('title')]);
  expect(marks()).toEqual([]);
  messages.rerender(<FieldIssueMessages root={container} issues={[watts, cop]} />);
  await waitFor(() => expect(marks()).toEqual([[fold(), 'error', 'Too high., In watts.']]));
  expect(fold().querySelector('summary')).toHaveTextContent('Error inside');
  openFold(fold());
  // The standby power has its message on its row now; the test points are still closed.
  const table = fold().querySelector('details')!;
  await waitFor(() => expect(marks()).toEqual([[table, 'error', 'Too high.']]));
  openFold(table);
  await waitFor(() => expect(marks()).toEqual([]));
  expect(within(container).getByText('Too high.')).toBeInTheDocument();
});

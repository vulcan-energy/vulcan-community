// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { expect, it, vi } from 'vitest';
import { GeometryEditorServicePortsProvider } from '../../../../geometry-editor-host/src/editorServicePorts';
import { unavailableGeometryWorkspaceResourcePort } from '../../../../geometry-editor-host/src/workspaceResourcePort';
import { emptyGeometryInspectorContributions } from '../../../../geometry-editor-host/src/inspectorContributions';
import type { GeometrySchemaPort } from '../../../../geometry-editor-host/src/schemaPort';
import { canonicalGeometrySchemaPort } from '../../lib/geometrySchemaPort';
import { ElementCreator } from '../ElementCreator';
import type { Element } from '../../geometry/types';
import { createGeometryStore, GeometryStoreProvider } from '../../stores/geometryStore';

// HEM:EPC inputs on global elements. An appliance whose target schema requires its energy supply
// (cooking) asks for it.
const epcRoot = {
  properties: { General: {}, Appliances: { $ref: '#/$defs/Appliances' } },
  $defs: {
    Appliances: { properties: { Oven: { $ref: '#/$defs/Cooking' }, Dishwasher: { type: 'object' } } },
    Cooking: { properties: { EnergySupply: { type: 'string' } }, required: ['EnergySupply'] },
  },
};
const fhsRoot = { properties: { General: {}, Appliances: { patternProperties: { 'Oven|Dishwasher': { enum: ['Default'] } } } } };

function renderGlobal(element: Element, schemaPort: Partial<GeometrySchemaPort>, state: Record<string, unknown> = {}) {
  const port = { ...canonicalGeometrySchemaPort, ...schemaPort };
  const store = createGeometryStore({ defaultDefaultsPath: null, schemaPort: port });
  store.setState({
    elementsById: { [element.id]: element }, elementIds: [element.id],
    defaultsJson: { EnergySupply: { 'mains elec': {}, 'mains gas': {} } }, defaultsLoading: false, ...state,
  } as never);
  render(
    <GeometryEditorServicePortsProvider
      schemaPort={port}
      workspaceResourcePort={unavailableGeometryWorkspaceResourcePort}
    >
      <GeometryStoreProvider store={store}>
        <ElementCreator selection={{ type: 'global', id: element.id } as never} setSelection={vi.fn()} useCard={false}
          inspectorContributions={emptyGeometryInspectorContributions} />
      </GeometryStoreProvider>
    </GeometryEditorServicePortsProvider>,
  );
  return store;
}

const renderAppliance = (appliancekey: string, root: unknown) => renderGlobal(
  { id: 'oven', type: 'Appliance', name: 'Oven', appliancekey, coordinates: [{ x: 1, y: 2, z: 0 }] } as Element,
  { getRootSchema: () => root as never, getApplianceKeys: () => ['Oven', 'Dishwasher'] },
);

it('asks for the oven energy supply and saves it in extra_json', async () => {
  const store = renderAppliance('Oven', epcRoot);
  // A required choice with no default asks "Choose" (UI_Conventions §7).
  const supply = screen.getAllByText('Choose').map((option) => option.closest('select')!).find((select) => [...select.options].some((option) => option.value === 'mains gas'))!;
  expect([...(supply as HTMLSelectElement).options].map((option) => option.value)).toEqual(['', 'mains elec', 'mains gas']);
  await userEvent.setup().selectOptions(supply, 'mains gas');
  expect(store.getState().elementsById.oven).toMatchObject({ extra_json: { EnergySupply: 'mains gas' } });
});

it.each([['Dishwasher', epcRoot], ['Oven', fhsRoot]])('asks no energy supply for %s where the schema has none', (key, root) => {
  renderAppliance(key, root);
  expect(screen.queryByText(/Energy supply/)).not.toBeInTheDocument();
});

// The battery inputs a target takes, each showing the default the converter applies (as its live check reports it).
const batteryDefaults = { targetValidation: { hemVersion: 'v', items: [], systemDefaults: { weatherCurves: [], derived: [
  ['battery_location', 'outside'], ['battery_age', 5], ['grid_charging_possible', true], ['grid_exporting_possible', false],
].map(([field, value]) => ({ path: '/EnergySupply/mains elec/ElectricBattery', field, value })) } } };
const battery = { id: 'battery', type: 'ElectricBattery', name: 'Battery', coordinates: [{ x: 1, y: 1, z: 0 }] } as Element;

it('asks for battery age, grid charging and export where the target takes them', async () => {
  const store = renderGlobal(battery, {
    targetRules: () => ({ batteryGridInputs: true }),
    getElementSubschema: () => ({ properties: { product_id: {}, battery_age: {}, battery_location: {} } }) as never,
  }, batteryDefaults);
  expect(screen.getByPlaceholderText('5')).toHaveValue('');
  // A blank choice shows the conversion's default chosen, with "default" in its label row.
  const charging = screen.getByRole('group', { name: 'Grid charging possible' });
  expect(within(charging).getByRole('button', { name: 'Yes' })).toHaveAttribute('aria-pressed', 'true');
  expect(within(screen.getByRole('group', { name: 'Grid exporting possible' })).getByRole('button', { name: 'No' })).toHaveAttribute('aria-pressed', 'true');
  expect(within(screen.getByRole('group', { name: 'Battery location' })).getByRole('button', { name: 'Outside' })).toHaveAttribute('aria-pressed', 'true');
  // Battery age, the two grid answers, the location and the supply limit follow their defaults.
  expect(screen.getAllByText('default')).toHaveLength(5);
  expect(store.getState().elementsById.battery.extra_json ?? {}).not.toHaveProperty('grid_charging_possible');
  expect(store.getState().validateElement(battery, store.getState().elementsById).issues.map((i) => i.fieldKey)).not.toContain('battery_location');
  // A HEM Database battery product states its own capacity and efficiency.
  const keys = store.getState().validateElement(battery, store.getState().elementsById).issues.map((i) => i.fieldKey);
  expect(keys).not.toContain('capacity');
  expect(keys).not.toContain('charge_discharge_efficiency_round_trip');
  expect(screen.queryByText(/Capacity|Efficiency/)).not.toBeInTheDocument();
  // The supply's grid import limit for charging, held on the battery.
  // Labels in sentence case, as the shared field labels give them.
  for (const label of ['Battery age', 'Grid charging possible', 'Grid exporting possible', 'Battery location', 'Grid import limit for charging (kW)']) {
    expect(screen.getByText(label)).toBeInTheDocument();
  }
  // A new build has no supply limit unless one is typed.
  const limit = screen.getByPlaceholderText('No limit');
  await userEvent.setup().type(limit, '7.2');
  expect(store.getState().elementsById.battery).toMatchObject({ extra_json: { power_limit_battery_import: 7.2 } });
  await userEvent.setup().clear(limit);
  expect(store.getState().elementsById.battery.extra_json ?? {}).not.toHaveProperty('power_limit_battery_import');
  // With no battery on the supply charging from the grid, the limit has nothing to cap.
  await userEvent.setup().click(within(charging).getByRole('button', { name: 'No' }));
  expect(store.getState().elementsById.battery).toMatchObject({ extra_json: { grid_charging_possible: false } });
  expect(screen.queryByText('Grid import limit for charging (kW)')).not.toBeInTheDocument();
});

const LIMIT = 'Grid import limit for charging (kW)';
const rules = (constructionBands: boolean) => ({
  targetRules: () => ({ batteryGridInputs: true, constructionBands }),
  getElementSubschema: () => ({ properties: { product_id: {}, battery_age: {}, battery_location: {} } }) as never,
});
const other = (id: string, extra_json: Record<string, unknown>) => ({ ...battery, id, name: id, extra_json }) as Element;
const offBattery = { ...battery, extra_json: { grid_charging_possible: false } } as Element;
const withOthers = (...others: Element[]) => ({ ...batteryDefaults, elementsById: Object.fromEntries([offBattery, ...others].map((e) => [e.id, e])), elementIds: [offBattery, ...others].map((e) => e.id) });

// HEMIE's 18.4 kW default is in its schema only: the pinned Orchestrator sends a blank on as no limit.
it.each([true, false])('shows that a blank supply limit is no limit (existing building: %s)', (existing) => {
  renderGlobal(battery, rules(existing), batteryDefaults);
  expect(screen.getByPlaceholderText('No limit')).toBeInTheDocument();
  expect(screen.getByText(LIMIT).closest('.field-label-row')).toHaveTextContent('default');
});

// HEM:EPC holds two or more batteries on one supply by place and name, so each one's defaults have its own path.
it('shows a battery of several on one supply its own defaults and the limit another one states', () => {
  const blank = other('Loft/1', {});
  renderGlobal(blank, rules(false), {
    targetValidation: { hemVersion: 'v', items: [], systemDefaults: { weatherCurves: [], derived: [
      { path: '/EnergySupply/mains elec/ElectricBattery/2 Garage', field: 'battery_age', value: 9 },
      { path: '/EnergySupply/mains elec/ElectricBattery/1 Loft~11', field: 'battery_age', value: 5 },
    ] } },
    elementsById: { 'Loft/1': blank, Garage: other('Garage', { power_limit_battery_import: 7.2 }) }, elementIds: ['Loft/1', 'Garage'],
  });
  expect(screen.getByPlaceholderText('5')).toBeInTheDocument();
  expect(screen.getByPlaceholderText('7.2')).toBeInTheDocument();
  expect(screen.getByText(LIMIT).closest('.field-label-row')).toHaveTextContent('from Garage');
});

it('hides the supply limit when every battery on the supply has grid charging off', () => {
  renderGlobal(offBattery, rules(false),
    withOthers(other('b2', { grid_charging_possible: false })));
  expect(screen.queryByText(LIMIT)).not.toBeInTheDocument();
});

it('keeps the supply limit when another battery on the supply charges from the grid', () => {
  renderGlobal(offBattery, rules(false),
    withOthers(other('b2', { grid_charging_possible: true })));
  expect(screen.getByText(LIMIT)).toBeInTheDocument();
});

it('ignores a charging battery on another supply', () => {
  renderGlobal(offBattery, rules(false),
    withOthers(other('b2', { grid_charging_possible: true, EnergySupply: 'mains gas' })));
  expect(screen.queryByText(LIMIT)).not.toBeInTheDocument();
});

it('asks for no battery grid input on a target without them', () => {
  const store = renderGlobal(battery, {});
  expect(store.getState().validateElement(battery, store.getState().elementsById).issues.map((i) => i.fieldKey))
    .toEqual(expect.arrayContaining(['battery_location', 'capacity', 'charge_discharge_efficiency_round_trip']));
  expect(screen.queryByText(/\(default\)/)).not.toBeInTheDocument();
  expect(screen.queryByText(/Grid charging/)).not.toBeInTheDocument();
});

function renderElement(element: Element, schemaPort: Partial<GeometrySchemaPort>) {
  const port = { ...canonicalGeometrySchemaPort, ...schemaPort };
  const store = createGeometryStore({ defaultDefaultsPath: null, schemaPort: port });
  store.setState({ elementsById: { [element.id]: element }, elementIds: [element.id], defaultsLoading: false } as never);
  render(
    <GeometryEditorServicePortsProvider schemaPort={port} workspaceResourcePort={unavailableGeometryWorkspaceResourcePort}>
      <GeometryStoreProvider store={store}>
        <ElementCreator selection={{ type: 'element', id: element.id } as never} setSelection={vi.fn()} useCard={false}
          inspectorContributions={emptyGeometryInspectorContributions} />
      </GeometryStoreProvider>
    </GeometryEditorServicePortsProvider>,
  );
  return store;
}

// A window's trickle vent is a vent drawn in it (Trickle vents row): the form asks no Yes/No that no engine reads.
it('asks no trickle vent Yes/No on an existing-building window, and offers Add trickle vent', () => {
  const window = {
    id: 'w', name: 'Window', type: 'BuildingElementTransparent', zoneId: 'z', floorId: '0',
    coordinates: [{ x: 0, y: 0, z: 0 }, { x: 1, y: 0, z: 0 }], width: 1, height: 1, area: 1, pitch: 90, base_height: 1,
    extra_json: { window_sections: [{ window_type: 'casement' }] },
  } as unknown as Element;
  renderElement(window, { targetRules: () => ({ constructionBands: true }) });
  expect(screen.queryByRole('group', { name: 'Trickle vent' })).toBeNull();
  expect(screen.getByRole('button', { name: 'Add trickle vent' })).toBeInTheDocument();
});

// A warm-air heater is a system category wherever the target schema has one.
const warmAirRoot = {
  properties: {
    General: {},
    HeatSourceWarmAir: { anyOf: [{ type: 'object', additionalProperties: { oneOf: [{ $ref: '#/$defs/Combustion' }] } }, { type: 'null' }] },
  },
  $defs: { Combustion: { type: 'object', properties: { type: { const: 'WarmAirCombustion' } } } },
};
const system = { id: 's', name: 'System', type: 'System', coordinates: [{ x: 1, y: 1, z: 0 }] } as unknown as Element;

it.each([[warmAirRoot, true], [fhsRoot, false]])('offers a warm-air heater category where the target has one', (root, offered) => {
  renderGlobal(system, { getRootSchema: () => root as never });
  const category = screen.getByText('Heat source').closest('select')!;
  expect([...category.options].map((option) => option.text).includes('Warm air heater')).toBe(offered);
});

// A pre-heated water source is a category where the target schema has one; a target that cannot run it
// (HEM:EPC, `unsupported.rs`) lists it disabled with the reason.
const PRE_HEATED_REFUSED = 'The HEM:EPC method does not yet say which installations are a pre-heated water source, so Vulcan cannot send one.';
it.each([
  ['FHS', { properties: { ...fhsRoot.properties, PreHeatedWaterSource: { type: 'object' } } }, [], 'offered'],
  ['HEM:EPC', { properties: { ...fhsRoot.properties, PreHeatedWaterSource: { type: 'object' } } },
    [{ on: 'PreHeatedWaterSource', code: 'E_EPC_UNSUPPORTED_SYSTEM', reason: PRE_HEATED_REFUSED, method_note: 'epc-pre-heated-water' }], 'refused'],
  ['a schema without one', fhsRoot, [], 'absent'],
] as const)('offers a pre-heated water source category on %s', (_target, root, choices, expected) => {
  renderGlobal(system, { getRootSchema: () => root as never }, { targetChoices: { existing: false, choices, fixed: choices } });
  const option = [...screen.getByText('Heat source').closest('select')!.options].find((o) => o.text === 'Pre-heated water');
  expect(option ? (option.disabled ? `refused` : 'offered') : 'absent').toBe(expected);
  if (option?.disabled) expect(option.title).toBe(PRE_HEATED_REFUSED);
});

// An existing building's converter builds its own storeys and reads only the zone's areas
// (`hemie.rs`): the zone shows no height or volume there.
it.each([[true, false], [false, true]])('shows the zone height and volume only where the target reads them (construction bands %s)', (constructionBands, shown) => {
  const port = { ...canonicalGeometrySchemaPort, targetRules: () => ({ constructionBands }) };
  const store = createGeometryStore({ defaultDefaultsPath: null, schemaPort: port });
  store.setState({ zones: [{ id: 'z', name: 'Zone 1', floorArea: 78.89, height: 2.4, volume: 189.34, livingroom_area: 50, restofdwelling_area: 28.89 }], defaultsLoading: false } as never);
  render(
    <GeometryEditorServicePortsProvider schemaPort={port} workspaceResourcePort={unavailableGeometryWorkspaceResourcePort}>
      <GeometryStoreProvider store={store}>
        <ElementCreator selection={{ type: 'zone', id: 'z' } as never} setSelection={vi.fn()} useCard={false}
          inspectorContributions={emptyGeometryInspectorContributions} />
      </GeometryStoreProvider>
    </GeometryEditorServicePortsProvider>,
  );
  expect(screen.queryByText('Mean height') !== null).toBe(shown);
  expect(screen.queryByText('Volume') !== null).toBe(shown);
  // No space is labelled living room: the living room area is entered here, and the rest follows from it.
  expect(screen.getByLabelText('Living room area')).toHaveValue('50');
  expect(screen.getByLabelText('Rest of dwelling area')).toHaveTextContent('28.89m²');
});

// Labels are a source of the living room area, not a prerequisite: with none labelled living room, it is typed here.
it('takes a typed living room area on the zone and shows the rest of the dwelling from it', async () => {
  const port = { ...canonicalGeometrySchemaPort, targetRules: () => ({ constructionBands: true }) };
  const store = createGeometryStore({ defaultDefaultsPath: null, schemaPort: port });
  store.setState({ zones: [{ id: 'z', name: 'Zone 1', floorArea: 80, height: 2.4, volume: 192 }], defaultsLoading: false } as never);
  render(
    <GeometryEditorServicePortsProvider schemaPort={port} workspaceResourcePort={unavailableGeometryWorkspaceResourcePort}>
      <GeometryStoreProvider store={store}>
        <ElementCreator selection={{ type: 'zone', id: 'z' } as never} setSelection={vi.fn()} useCard={false}
          inspectorContributions={emptyGeometryInspectorContributions} />
      </GeometryStoreProvider>
    </GeometryEditorServicePortsProvider>,
  );
  const living = screen.getByLabelText('Living room area');
  expect(living).toHaveValue('');
  await userEvent.type(living, '24{Enter}');
  expect(store.getState().zones[0]).toMatchObject({ livingroom_area: 24, restofdwelling_area: 56 });
  expect(screen.getByLabelText('Rest of dwelling area')).toHaveTextContent('56m²');
  // A blank clears it, and the rest goes with it.
  await userEvent.clear(screen.getByLabelText('Living room area'));
  await userEvent.tab();
  expect(store.getState().zones[0]?.livingroom_area).toBeUndefined();
  expect(store.getState().zones[0]?.restofdwelling_area).toBeUndefined();
});

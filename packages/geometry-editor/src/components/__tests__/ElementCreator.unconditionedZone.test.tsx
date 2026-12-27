// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, expect, it, vi } from 'vitest';
import epcSchema from '../../../../../data/schemas/hem_epc_orchestrator_input.schema.json';
import { GeometryEditorServicePortsProvider } from '../../../../geometry-editor-host/src/editorServicePorts';
import { unavailableGeometryWorkspaceResourcePort } from '../../../../geometry-editor-host/src/workspaceResourcePort';
import { emptyGeometryInspectorContributions } from '../../../../geometry-editor-host/src/inspectorContributions';
import type { GeometrySchemaPort } from '../../../../geometry-editor-host/src/schemaPort';
import { canonicalGeometrySchemaPort } from '../../lib/geometrySchemaPort';
import { __setSchemaObjectForTests } from '../../lib/schemaCache';
import { ElementCreator } from '../ElementCreator';
import type { Element } from '../../geometry/types';
import { createGeometryStore, GeometryStoreProvider } from '../../stores/geometryStore';

afterEach(() => __setSchemaObjectForTests(null as never));

const BACK_BOILER_REFUSED = 'This HEM:EPC version cannot run a back boiler, and there is no other way to enter one.';
const DIRECT_REFUSED = 'This HEM:EPC version cannot run an unconditioned zone by the direct method. Use the calculated method and state the zone\'s elements.';

// An unconditioned zone (an unheated garage or porch) on a HEM:EPC new build: a Systems row holding
// the zone, and the unheated-space elements that border it.
function renderSelected(elements: Element[], selected: string, { existing = false, hemieForm = existing, products = false }: { existing?: boolean; hemieForm?: boolean; products?: boolean } = {}) {
  __setSchemaObjectForTests(epcSchema as never);
  const port: GeometrySchemaPort = { ...canonicalGeometrySchemaPort, targetSchemaMode: () => 'core', targetRules: () => ({ constructionBands: hemieForm, hemDatabaseProducts: products }) };
  const store = createGeometryStore({ defaultDefaultsPath: null, schemaPort: port });
  store.setState({
    elementsById: Object.fromEntries(elements.map((e) => [e.id, e])), elementIds: elements.map((e) => e.id),
    complianceSettings: { IsExistingBuilding: existing }, defaultsLoading: false,
    // The target's refusals, as the host reads them when the target loads (`unsupported.rs`).
    targetChoices: { existing, choices: existing ? [] : [
      { on: 'ZoneUnconditioned', field: 'method', value: 'Direct', code: 'E_EPC_UNSUPPORTED_SYSTEM', reason: DIRECT_REFUSED, method_note: 'epc-unconditioned-zone-direct' },
      { on: 'HeatSourceWet', field: 'type', value: 'BackBoiler', code: 'E_EPC_UNSUPPORTED_SYSTEM', reason: BACK_BOILER_REFUSED, method_note: 'epc-unsupported-heating' },
    ] },
  } as never);
  const element = elements.find((e) => e.id === selected)!;
  render(
    <GeometryEditorServicePortsProvider schemaPort={port} workspaceResourcePort={unavailableGeometryWorkspaceResourcePort}>
      <GeometryStoreProvider store={store}>
        <ElementCreator selection={{ type: element.type === 'System' ? 'global' : 'element', id: selected } as never} setSelection={vi.fn()}
          useCard={false} inspectorContributions={emptyGeometryInspectorContributions} />
      </GeometryStoreProvider>
    </GeometryEditorServicePortsProvider>,
  );
  return store;
}

const system = (extra?: Record<string, unknown>, subcategory?: string) => ({
  id: 'garage', name: 'Garage', type: 'System', zoneId: 'z', coordinates: [{ x: 1, y: 1, z: 0 }],
  ...(subcategory ? { subcategory } : {}), ...(extra ? { extra_json: extra } : {}),
}) as unknown as Element;
const garage = (zone: Record<string, unknown>) => system({ ZoneUnconditioned: { Garage: zone } }, 'ZoneUnconditioned');
// The garage zone's elements, as the editor stores them in the System row's extra_json.
const garageElements = (store: ReturnType<typeof createGeometryStore>) =>
  (store.getState().elementsById.garage.extra_json as { ZoneUnconditioned: { Garage: { building_element: Record<string, Record<string, unknown>> } } })
    .ZoneUnconditioned.Garage.building_element;
const wall = (extra: Record<string, unknown>) => ({
  id: 'wall', name: 'Garage wall', type: 'BuildingElementAdjacentUnconditionedSpace_Simple', zoneId: 'z',
  width: 4, height: 2.4, area: 9.6, pitch: 90, parent_element: null, coordinates: [{ x: 0, y: 0, z: 0 }, { x: 4, y: 0, z: 0 }],
  extra_json: { u_value: 0.3, ...extra },
}) as unknown as Element;
const categories = () => [...(screen.getByText('Heat source').closest('select') as HTMLSelectElement).options].map((o) => o.text);

it.each([[false, true], [true, false]])('offers the unconditioned zone category on a new build only (existing %s)', async (existing, offered) => {
  const store = renderSelected([system()], 'garage', { existing });
  expect(categories().includes('Unconditioned zone')).toBe(offered);
  if (!offered) return;
  await userEvent.setup().selectOptions(screen.getByText('Heat source').closest('select')!, 'ZoneUnconditioned');
  // Calculated is the only method HEM:EPC takes, so choosing the category states it.
  expect(store.getState().elementsById.garage).toMatchObject({ subcategory: 'ZoneUnconditioned', extra_json: { ZoneUnconditioned: { Garage: { method: 'Calculated' } } } });
});

it('edits the zone envelope and shows Direct disabled with its reason; opening writes nothing', async () => {
  const before = garage({ method: 'Calculated' });
  const store = renderSelected([before], 'garage');
  expect(store.getState().elementsById.garage).toBe(before);
  expect(screen.getByRole('button', { name: 'Direct' })).toHaveAttribute('aria-disabled', 'true');
  expect(screen.getByRole('button', { name: 'Direct' })).toHaveAccessibleDescription(DIRECT_REFUSED);
  const user = userEvent.setup();
  await user.click(screen.getByRole('button', { name: 'Add window' }));
  await user.click(screen.getByRole('button', { name: 'Add wall or roof' }));
  expect(store.getState().elementsById.garage.extra_json).toEqual({ ZoneUnconditioned: { Garage: { method: 'Calculated', building_element: {
    'Window': { type: 'BuildingElementZoneUnconditionedTransparent' }, 'Wall': { type: 'BuildingElementZoneUnconditionedOpaque' },
  } } } });
  // The ventilation coefficient's blank is HEM's own default.
  expect(screen.getByText(/Ventilation coefficient/)).toBeInTheDocument();
  expect(screen.getByPlaceholderText('0.5')).toHaveValue('');
  expect(screen.queryByText(/Adjustment factor/)).not.toBeInTheDocument();
  await user.click(screen.getByRole('button', { name: 'Remove Window' }));
  expect(Object.keys(garageElements(store))).toEqual(['Wall']);
});

it('switches a Direct zone from a CSV to Calculated, dropping the Direct inputs', async () => {
  const store = renderSelected([garage({ method: 'Direct', factor_adjustment_unconditioned_zone: 0.5 })], 'garage');
  await userEvent.setup().click(screen.getByRole('button', { name: 'Calculated' }));
  expect(store.getState().elementsById.garage.extra_json).toEqual({ ZoneUnconditioned: { Garage: { method: 'Calculated' } } });
});

it('links an unheated-space element to a zone, and back to its resistance', async () => {
  const store = renderSelected([wall({ thermal_resistance_unconditioned_space: 0.5 }), garage({ method: 'Calculated' })], 'wall');
  const user = userEvent.setup();
  const from = screen.getByRole('group', { name: 'Unheated space from' });
  await user.click(within(from).getByRole('button', { name: 'Unconditioned zone' }));
  expect(store.getState().elementsById.wall.extra_json).toEqual({ u_value: 0.3, ZoneUnconditioned: 'Garage' });
  await user.click(within(from).getByRole('button', { name: 'Resistance' }));
  expect(store.getState().elementsById.wall.extra_json).toEqual({ u_value: 0.3 });
});

it('adds a zone when the model has none', async () => {
  const store = renderSelected([wall({})], 'wall');
  await userEvent.setup().click(screen.getByRole('button', { name: 'Unconditioned zone' }));
  const zone = Object.values(store.getState().elementsById).find((e) => e.type === 'System')!;
  expect(zone).toMatchObject({ name: 'Unconditioned zone', subcategory: 'ZoneUnconditioned', extra_json: { ZoneUnconditioned: { 'Unconditioned zone': { method: 'Calculated' } } } });
  expect(store.getState().elementsById.wall.extra_json).toMatchObject({ ZoneUnconditioned: 'Unconditioned zone' });
});

it('asks nothing about zones on an existing building', () => {
  renderSelected([wall({})], 'wall', { existing: true });
  expect(screen.queryByText('Unheated space from')).not.toBeInTheDocument();
});

it('reads the target, not the row: an existing-building row on a target without HEMIE form still asks about zones', () => {
  renderSelected([wall({})], 'wall', { existing: true, hemieForm: false });
  expect(screen.getByText('Unheated space from')).toBeInTheDocument();
});

it('fills a zone window in order, with its area from width × height and shading as rows, never JSON', async () => {
  const store = renderSelected([garage({ method: 'Calculated', building_element: { Window: { type: 'BuildingElementZoneUnconditionedTransparent' } } })], 'garage');
  expect(screen.getByRole('button', { name: 'Element type' })).toHaveTextContent('Unconditioned zone');
  // Area (from width × height) first, then the fields as a user fills them, then shading.
  const order = ['u_value', 'g_value', 'frame_area_fraction', 'orientation360', 'pitch', 'width', 'height', 'base_height'];
  const keys = [...document.querySelectorAll('[data-field-key]')].map((n) => n.getAttribute('data-field-key'));
  expect(keys.filter((key) => order.includes(key ?? ''))).toEqual(['u_value', 'g_value', 'frame_area_fraction', 'orientation360', 'pitch', 'width', 'height', 'base_height']);
  expect(screen.getByText('Orientation')).toBeInTheDocument();
  expect(screen.getByText('from width × height')).toBeInTheDocument();
  const user = userEvent.setup();
  const window = () => garageElements(store).Window;
  const field = (key: string) => within(document.querySelector<HTMLElement>(`[data-field-key="${key}"]`)!).getByRole('textbox');
  await user.type(field('width'), '1.2');
  await user.type(field('height'), '1.5');
  await user.tab();
  expect(window()).toMatchObject({ width: 1.2, height: 1.5, area: 1.8 });
  await user.click(screen.getByRole('button', { name: 'Add shading' }));
  expect(window().shading).toEqual([{ type: 'overhang' }]);
  expect(document.querySelector('[data-field-key="depth"]')).not.toBeNull();
  expect(document.body.textContent).not.toMatch(/\{"type"/);
  await user.click(screen.getByRole('button', { name: 'Remove shading 1' }));
  expect(window()).not.toHaveProperty('shading');
});

it('keeps a stored window area that differs from width × height until the user resets it', async () => {
  const store = renderSelected([garage({ method: 'Calculated', building_element: { Window: {
    type: 'BuildingElementZoneUnconditionedTransparent', width: 1, height: 1, area: 2, g_value: 0.6,
  } } })], 'garage');
  const window = () => garageElements(store).Window;
  expect(screen.queryByText('from width × height')).not.toBeInTheDocument();
  const user = userEvent.setup();
  const gValue = within(document.querySelector<HTMLElement>('[data-field-key="g_value"]')!).getByRole('textbox');
  await user.clear(gValue);
  await user.type(gValue, '0.5');
  await user.tab();
  expect(window()).toMatchObject({ g_value: 0.5, area: 2 });
  await user.click(screen.getByRole('button', { name: 'Use width × height' }));
  expect(window()).toMatchObject({ area: 1 });
  expect(screen.getByText('from width × height')).toBeInTheDocument();
});

it('keeps the shading values the new kind takes', async () => {
  const store = renderSelected([garage({ method: 'Calculated', building_element: { Window: {
    type: 'BuildingElementZoneUnconditionedTransparent', shading: [{ type: 'overhang', depth: 0.5, distance: 0.2 }],
  } } })], 'garage');
  const shading = () => garageElements(store).Window.shading;
  const user = userEvent.setup();
  await user.selectOptions(screen.getByLabelText('Shading 1'), 'sidefinleft');
  expect(shading()).toEqual([{ type: 'sidefinleft', depth: 0.5, distance: 0.2 }]);
  await user.selectOptions(screen.getByLabelText('Shading 1'), 'obstacle');
  expect(shading()).toEqual([{ type: 'obstacle', distance: 0.2 }]);
});

it('keeps a CSV window area when width and height are entered later; a near-equal area counts as derived', async () => {
  const store = renderSelected([garage({ method: 'Calculated', building_element: {
    Window: { type: 'BuildingElementZoneUnconditionedTransparent', area: 2 },
    Square: { type: 'BuildingElementZoneUnconditionedTransparent', width: 1.25, height: 1.25, area: 1.5625 },
  } })], 'garage');
  const window = () => garageElements(store).Window;
  expect(screen.getAllByText('from width × height')).toHaveLength(1);
  const user = userEvent.setup();
  const field = (key: string) => within(document.querySelectorAll<HTMLElement>(`[data-field-key="${key}"]`)[0]).getByRole('textbox');
  await user.type(field('width'), '1');
  await user.type(field('height'), '1');
  await user.tab();
  expect(window()).toMatchObject({ width: 1, height: 1, area: 2 });
  expect(screen.getByRole('button', { name: 'Use width × height' })).toBeInTheDocument();
});

it('lists a heat source type the target cannot run disabled, with its reason', () => {
  renderSelected([system({ HeatSourceWet: { Garage: { type: 'Boiler' } } }, 'HeatSourceWet')], 'garage', { products: true });
  const back = screen.getByRole('option', { name: 'Back boiler' }) as HTMLOptionElement;
  expect(back.disabled).toBe(true);
  expect(back.title).toBe(BACK_BOILER_REFUSED);
  expect((screen.getByRole('option', { name: 'Boiler' }) as HTMLOptionElement).disabled).toBe(false);
});

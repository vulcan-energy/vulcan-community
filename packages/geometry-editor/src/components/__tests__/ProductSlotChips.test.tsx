// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import React from 'react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it } from 'vitest';
import type { GeometryProductSlot } from '../../../../geometry-editor-host/src/inspectorContributions';
import { createGeometryStore, GeometryStoreProvider } from '../../stores/geometryStore';
import { ProductSlotChips } from '../ProductSlotChips';

afterEach(cleanup);

const slot = (row: string, slot: Partial<GeometryProductSlot>): GeometryProductSlot => ({
  path: `/HeatSourceWet/${row}`, system_type: 'HeatPump', source: 'product', rule: 'picked on the element',
  technology_types: ['Air Source Heat Pump'], candidates: [], row, ...slot,
});

function renderChips(name: string, slots: GeometryProductSlot[] | undefined, withPicker = true, pickerShows = false) {
  const store = createGeometryStore();
  store.getState().setTargetValidation({ hemVersion: '0.13.2', items: [], productSlots: slots });
  const productCatalogue = {
    hasAppliedSystemData: () => false,
    renderSystemSource: () => null,
    renderAdvancedHotWaterAction: () => null,
    ...(withPicker && { pickerShowsProduct: () => pickerShows, renderProductSlot: ({ slot }: { slot: GeometryProductSlot }) => <div>picker for {slot.path}</div> }),
  };
  return render(
    <GeometryStoreProvider store={store}>
      <ProductSlotChips element={{ name }} productCatalogue={productCatalogue} onPatchExtraJson={() => {}} />
    </GeometryStoreProvider>,
  );
}

it('renders nothing when the conversion reports no slot for the element', () => {
  expect(renderChips('Heat pump', undefined).container.innerHTML).toBe('');
  expect(renderChips('Heat pump', [slot('Other', { product_id: 1 })]).container.innerHTML).toBe('');
});

it('names the source, gives the product and rule on hover, and shows the picker with no click', () => {
  renderChips('Heat pump', [slot('Heat pump', { product_id: 600001, source: 'default', label: 'HEM Default MEV', rule: 'the only centralised MEV product' })]);
  const chip = screen.getByRole('button', { name: 'HEM Default MEV · default' });
  expect(chip).toHaveAccessibleDescription('HEM Default MEV. The only centralised MEV product.');
  expect(screen.getByText('picker for /HeatSourceWet/Heat pump')).toBeTruthy();
  fireEvent.click(chip);
  expect(screen.getByText('picker for /HeatSourceWet/Heat pump')).toBeTruthy();
});

it('shows a picked product as Product', () => {
  renderChips('Heat pump', [slot('Heat pump', { product_id: 693003, label: 'HEM Default ASHP 6kW' })]);
  expect(screen.getByRole('button', { name: 'HEM Default ASHP 6kW' })).toHaveAccessibleDescription('HEM Default ASHP 6kW. Picked on the element.');
});

// The conversion's error on the slot's path says what to pick: one message for one fault.
it('gives a needed pick no chip, only its picker', () => {
  renderChips('Heat pump', [slot('Heat pump', { product_id: null, rule: 'pick the heat-pump size' })]);
  expect(screen.queryByRole('button')).toBeNull();
  expect(screen.getByText('picker for /HeatSourceWet/Heat pump')).toBeTruthy();
});

it('hides the chip of an element changed since the check, and keeps its picker', () => {
  const store = createGeometryStore();
  const pump = { id: 'hp', name: 'Heat pump' };
  store.setState({ elementsById: { hp: { ...pump, extra_json: { a: 1 } } } } as never);
  store.getState().setTargetValidation({ hemVersion: '0.13.2', items: [], productSlots: [slot('Heat pump', { product_id: 1 })], elementsById: { hp: {} } });
  render(
    <GeometryStoreProvider store={store}>
      <ProductSlotChips element={pump} onPatchExtraJson={() => {}}
        productCatalogue={{ hasAppliedSystemData: () => false, renderSystemSource: () => null, renderAdvancedHotWaterAction: () => null, renderProductSlot: () => <div>picker</div> }} />
    </GeometryStoreProvider>,
  );
  expect(screen.queryByRole('button')).toBeNull();
  expect(screen.getByText('picker')).toBeTruthy();
});

// The picker shows the element's own pick; the chip would say the same, so only the picker stays.
it('gives no chip where the picker shows the pick, and keeps the picker', () => {
  renderChips('Heat pump', [slot('Heat pump', { product_id: 693003, label: 'HEM Default ASHP 6kW' })], true, true);
  expect(screen.queryByRole('button')).toBeNull();
  expect(screen.getByText('picker for /HeatSourceWet/Heat pump')).toBeTruthy();
});

// The converter names a Wet Emitter's missing type on its product_id (E_RADIATOR_TYPE): the message sits under Type.
it('marks a slot on the row itself as the row\'s product_id field', () => {
  const { container } = renderChips('Radiator', [slot('Radiator', { path: '/Wet Emitters/Radiator', row_path: '/Wet Emitters/Radiator', product_id: null })]);
  expect(container.querySelector('[data-field-key="product_id"]')?.textContent).toBe('picker for /Wet Emitters/Radiator');
  cleanup();
  expect(renderChips('Heat pump', [slot('Heat pump', { row_path: '/HeatSourceWet', product_id: null })]).container.querySelector('[data-field-key]')).toBeNull();
});

// The network's product is asked for on its picker, for a heat interface unit and a booster heat pump alike.
it.each(['EnergySupply', 'EnergySupply_heat_network'])('marks a heat network slot as the plant\'s %s field', (field) => {
  const { container } = renderChips('Plant', [slot('Plant', { path: `/HeatSourceWet/hp/${field}`, row_path: '/HeatSourceWet/hp', product_id: null })]);
  expect(container.querySelector(`[data-field-key="${field}"]`)?.textContent).toBe(`picker for /HeatSourceWet/hp/${field}`);
});

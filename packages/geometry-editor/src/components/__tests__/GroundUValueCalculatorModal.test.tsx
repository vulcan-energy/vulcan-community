// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { fireEvent, render, screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { GroundUValueCalculatorModal } from '../GroundUValueCalculatorModal';
import { setGroundUValueCalculator } from '../../lib/groundFloor';

// HEM:EPC targets require IsExistingBuilding; other targets do not.
const rules = vi.hoisted(() => ({ requiredMetadataRows: ['IsExistingBuilding'] as string[] }));
vi.mock('../../hooks/useTargetRules', () => ({ useTargetRules: () => rules }));

const show = (currentData: Record<string, unknown>, advancedFieldsData: Record<string, unknown>) =>
  render(<GroundUValueCalculatorModal isOpen onClose={() => {}} onApply={() => {}} basis={{ totalArea: 100, perimeter: 40 }}
    currentData={{ total_area: 100, perimeter: 40, thickness_walls: 0.3, ...currentData }}
    advancedFieldsData={{ thermal_resistance_floor_construction: 0.05, ...advancedFieldsData }} />);

it('lists an edge insulation thickness as still needed until a thickness or conductivity is given', () => {
  const { unmount } = show({ floor_type: 'Slab_edge_insulation' },
    { edge_insulation: [{ type: 'horizontal', width: 1, edge_thermal_resistance: 1.5 }] });
  expect(screen.getByText(/Still needed:/)).toHaveTextContent('Edge insulation thickness');
  unmount();
  show({ floor_type: 'Slab_edge_insulation' },
    { edge_insulation: [{ type: 'horizontal', width: 1, edge_thermal_resistance: 1.5, thickness: 0.06 }] });
  expect(screen.queryByText(/Still needed:/)).not.toBeInTheDocument();
});

it('lists the basement wall resistance as needed for a heated basement on HEM:EPC only', () => {
  rules.requiredMetadataRows = ['IsExistingBuilding'];
  const { unmount } = show({ floor_type: 'Heated_basement', depth_basement_floor: 2 }, {});
  expect(screen.getByText(/Still needed:/)).toHaveTextContent('Basement wall R below ground');
  expect(screen.getByText(/basement walls below ground/)).toBeInTheDocument();
  unmount();
  // FHS and Core take the basement floor alone; its walls are entered as walls.
  rules.requiredMetadataRows = [];
  show({ floor_type: 'Heated_basement', depth_basement_floor: 2 }, {});
  expect(screen.queryByText(/Still needed:/)).not.toBeInTheDocument();
  expect(screen.getByText(/The basement walls are entered as walls/)).toBeInTheDocument();
});

it('shows and applies no U-value while the wind speed is not a number', () => {
  rules.requiredMetadataRows = [];
  setGroundUValueCalculator(() => 0.5);
  show({ floor_type: 'Suspended_floor' }, { height_upper_surface: 0.3, thermal_transm_walls: 1.5, area_per_perimeter_vent: 0.003, thermal_resist_insul: 0, shield_fact_location: 'Sheltered' });
  const apply = screen.getByRole('button', { name: 'Calculate and apply' });
  expect(apply).toBeEnabled();
  const wind = screen.getByLabelText(/Wind speed v/);
  fireEvent.focus(wind);
  fireEvent.change(wind, { target: { value: '5' } });
  fireEvent.change(wind, { target: { value: '5 m/s' } });
  expect(apply).toBeDisabled();
  fireEvent.change(wind, { target: { value: '5' } });
  expect(apply).toBeEnabled();
  setGroundUValueCalculator(null);
});

it('closes only on a click that starts and ends on the backdrop', () => {
  const onClose = vi.fn();
  render(<GroundUValueCalculatorModal isOpen onClose={onClose} onApply={() => {}} basis={{ totalArea: 100, perimeter: 40 }}
    currentData={{ total_area: 100, perimeter: 40, thickness_walls: 0.3, floor_type: 'Slab_no_edge_insulation' }} advancedFieldsData={{}} />);
  const backdrop = document.querySelector('.modal-backdrop') as HTMLElement;
  // A press alone, or a text selection dragged out of the dialog, does not close it.
  fireEvent.mouseDown(backdrop);
  expect(onClose).not.toHaveBeenCalled();
  fireEvent.mouseDown(screen.getByText('Ground floor U-value calculator'));
  fireEvent.click(backdrop);
  expect(onClose).not.toHaveBeenCalled();
  fireEvent.mouseDown(backdrop);
  fireEvent.click(backdrop);
  expect(onClose).toHaveBeenCalledTimes(1);
});

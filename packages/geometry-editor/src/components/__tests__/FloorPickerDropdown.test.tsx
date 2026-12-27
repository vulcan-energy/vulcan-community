// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import React from 'react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { Element } from '../../geometry/types';
import type { ValidationResult } from '../../geometry/validation/types';
import { FloorPickerDropdown } from '../canvas/FloorPickerDropdown';
import { elementFixture } from '../../lib/__tests__/elementFixture';
import { fakeFabricPresetRules, registerFakeFabricPresets } from '../../lib/__tests__/fakeFabricPresets';
import { setFabricPresetRules } from '../../lib/fabricPreset';

registerFakeFabricPresets();

describe('FloorPickerDropdown', () => {
  // Two floors with 2.4 m vertical walls. Storey heights are derived from those walls.
  const floors = [
    { id: 'floor-0', name: '0', zIndex: 0, height: 2.4, isRoofSpace: false },
    { id: 'floor-1', name: '1', zIndex: 1, height: 2.4, isRoofSpace: true },
  ];

  const elementsById: Record<string, Element> = {
    wall0: {
      id: 'wall0',
      name: 'Ground wall',
      type: 'BuildingElementOpaque',
      width: 2,
      height: 2.4,
      area: 4.8,
      pitch: 90,
      floorId: 'floor-0',
      coordinates: [{ x: 0, y: 0, z: 0 }, { x: 2, y: 0, z: 0 }],
      zoneId: 'zone-1',
      parent_element: null,
    },
    wall1: {
      id: 'wall1',
      name: 'First wall',
      type: 'BuildingElementOpaque',
      width: 2,
      height: 2.4,
      area: 4.8,
      pitch: 90,
      floorId: 'floor-1',
      coordinates: [{ x: 0, y: 0, z: 1 }, { x: 2, y: 0, z: 1 }],
      zoneId: 'zone-1',
      parent_element: null,
    },
    // F2's other walls: with the first, they close its outline, so F2 is a storey over F1's wall.
    ...Object.fromEntries(([['wall1e', [2, 0], [2, 2]], ['wall1n', [2, 2], [0, 2]], ['wall1w', [0, 2], [0, 0]]] as const).map(([id, a, b]) => [id, {
      id, name: `First wall ${id.slice(-1)}`, type: 'BuildingElementOpaque' as const, width: 2, height: 2.4, area: 4.8, pitch: 90, floorId: 'floor-1',
      coordinates: [{ x: a[0], y: a[1], z: 1 }, { x: b[0], y: b[1], z: 1 }], zoneId: 'zone-1', parent_element: null,
    }])),
    // F2's floor, drawn over the ground-floor wall: F1's walls run to it.
    floor1: elementFixture({
      id: 'floor1',
      name: 'First floor',
      type: 'BuildingElementAdjacentConditionedSpace',
      pitch: 180,
      floorId: 'floor-1',
      coordinates: [{ x: 0, y: 0, z: 1 }, { x: 2, y: 0, z: 1 }, { x: 2, y: 2, z: 1 }, { x: 0, y: 2, z: 1 }],
      zoneId: 'zone-1',
      parent_element: null,
    }),
  };

  it('switches floors when a floor row is clicked', () => {
    const onSelectFloor = vi.fn();

    render(
      <FloorPickerDropdown
        currentFloorZ={0}
        floors={floors}
        elementsById={elementsById}
        onSelectFloor={onSelectFloor}
        onAddFloor={vi.fn()}
        onDeleteFloor={vi.fn()}
      />,
    );

    fireEvent.click(screen.getByRole('button', { description: 'Current floor' }));
    fireEvent.click(screen.getByRole('option', { name: /f2/i }));

    expect(onSelectFloor).toHaveBeenCalledWith(1);
  });

  it('shows a validation toast when trying to add an existing floor', () => {
    const onAddFloor = vi.fn();

    render(
      <FloorPickerDropdown
        currentFloorZ={0}
        floors={floors}
        elementsById={elementsById}
        onSelectFloor={vi.fn()}
        onAddFloor={onAddFloor}
        onDeleteFloor={vi.fn()}
      />,
    );

    fireEvent.click(screen.getByRole('button', { description: 'Current floor' }));
    const addInput = screen.getByLabelText('Floor number to add');
    expect(addInput).toHaveAttribute('placeholder', '3');
    fireEvent.change(addInput, { target: { value: '1' } });
    expect(screen.getByText('F1: Ground exists')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Empty' }));

    expect(onAddFloor).not.toHaveBeenCalled();
    expect(screen.getByText('F1: Ground already exists')).toBeInTheDocument();
  });

  it('converts entered FHS floor numbers to internal canvas floors when adding', () => {
    const onAddFloor = vi.fn();

    render(
      <FloorPickerDropdown
        currentFloorZ={0}
        floors={floors}
        elementsById={elementsById}
        onSelectFloor={vi.fn()}
        onAddFloor={onAddFloor}
        onDeleteFloor={vi.fn()}
      />,
    );

    fireEvent.click(screen.getByRole('button', { description: 'Current floor' }));
    const addInput = screen.getByLabelText('Floor number to add');
    fireEvent.change(addInput, { target: { value: '0' } });
    fireEvent.click(screen.getByRole('button', { name: 'Empty' }));

    expect(onAddFloor).toHaveBeenCalledWith(-1);
  });

  it('says why a floor cannot be added in 3D, to keyboard and screen reader users too', () => {
    const onAddFloor = vi.fn();
    render(
      <FloorPickerDropdown currentFloorZ={0} floors={floors} elementsById={elementsById} addDisabled
        onSelectFloor={vi.fn()} onAddFloor={onAddFloor} onDeleteFloor={vi.fn()} />,
    );
    fireEvent.click(screen.getByRole('button', { description: 'Current floor' }));
    const empty = screen.getByRole('button', { name: 'Empty' });
    expect(empty).toHaveAttribute('aria-disabled', 'true');
    expect(empty).toHaveAccessibleDescription('Switch to 2D view to add a floor');
    fireEvent.click(empty);
    expect(onAddFloor).not.toHaveBeenCalled();
  });

  it('adds nothing while the floor number is not a whole number, and adds once it is', () => {
    const onAddFloor = vi.fn();
    render(
      <FloorPickerDropdown currentFloorZ={0} floors={floors} elementsById={elementsById}
        onSelectFloor={vi.fn()} onAddFloor={onAddFloor} onDeleteFloor={vi.fn()} />,
    );
    fireEvent.click(screen.getByRole('button', { description: 'Current floor' }));
    const addInput = screen.getByLabelText('Floor number to add');
    const empty = screen.getByRole('button', { name: 'Empty' });
    fireEvent.focus(addInput);
    fireEvent.change(addInput, { target: { value: '3' } });
    fireEvent.change(addInput, { target: { value: '3.' } });
    expect(empty).toHaveAttribute('aria-disabled', 'true');
    fireEvent.keyDown(addInput, { key: 'Enter' });
    fireEvent.click(empty);
    expect(onAddFloor).not.toHaveBeenCalled();
    fireEvent.change(addInput, { target: { value: '3' } });
    expect(empty).not.toHaveAttribute('aria-disabled');
    fireEvent.click(empty);
    expect(onAddFloor).toHaveBeenCalledWith(2);
  });

  // A saved model's 2.4 m walls on two storeys: F1 runs to the floor above, F2 to its ceiling.
  it('shows each floor\'s base and ceiling height, and a floor zone only under a storey', () => {
    render(
      <FloorPickerDropdown
        currentFloorZ={0}
        floors={floors}
        elementsById={elementsById}
        onSelectFloor={vi.fn()}
        onAddFloor={vi.fn()}
        onDeleteFloor={vi.fn()}
        onUpdateFloor={vi.fn()}
      />,
    );

    fireEvent.click(screen.getByRole('button', { description: 'Current floor' }));
    const groundInput = screen.getByLabelText('Base height for F1: Ground in metres');
    const upperInput = screen.getByLabelText('Base height for F2 in metres');
    expect(groundInput).toHaveAttribute('type', 'text');
    expect(upperInput).toHaveAttribute('type', 'text');
    expect(groundInput).toHaveValue('0');
    expect(upperInput).toHaveValue('');
    expect(upperInput).toHaveAttribute('placeholder', '2.4');
    // The walls are unchanged: F1's ceiling is its 2.4 m walls less the 0.25 m floor zone.
    const groundCeiling = screen.getByLabelText('Ceiling height for F1: Ground in metres');
    expect(groundCeiling).toHaveValue('');
    expect(groundCeiling).toHaveAttribute('placeholder', '2.15');
    expect(screen.getByLabelText('Floor zone for F1: Ground in metres')).toHaveAttribute('placeholder', '0.25');
    // The top storey runs to its ceiling: no floor zone.
    expect(screen.getByLabelText('Ceiling height for F2 in metres')).toHaveAttribute('placeholder', '2.4');
    expect(screen.queryByLabelText('Floor zone for F2 in metres')).not.toBeInTheDocument();
  });

  it('types a ceiling height, under a storey or not; an emptied one goes back to the walls', () => {
    const onUpdateFloor = vi.fn();
    const typedFloors = [{ ...floors[0]!, height: 2.5, heightUserOverride: true }, floors[1]!];
    render(
      <FloorPickerDropdown
        currentFloorZ={0}
        floors={typedFloors}
        elementsById={elementsById}
        onSelectFloor={vi.fn()}
        onAddFloor={vi.fn()}
        onDeleteFloor={vi.fn()}
        onUpdateFloor={onUpdateFloor}
      />,
    );
    fireEvent.click(screen.getByRole('button', { description: 'Current floor' }));
    const ground = screen.getByLabelText('Ceiling height for F1: Ground in metres');
    expect(ground).toHaveValue('2.5');
    fireEvent.change(ground, { target: { value: '' } });
    fireEvent.blur(ground);
    expect(onUpdateFloor).toHaveBeenLastCalledWith('floor-0', { heightUserOverride: false });
    // A DESNZ archetype's 2.0 m ceiling: the store gives the walls under a storey the floor zone on top.
    fireEvent.change(ground, { target: { value: '2' } });
    fireEvent.blur(ground);
    expect(onUpdateFloor).toHaveBeenLastCalledWith('floor-0', { height: 2, heightUserOverride: true });
    const upper = screen.getByLabelText('Ceiling height for F2 in metres');
    fireEvent.change(upper, { target: { value: '2' } });
    fireEvent.blur(upper);
    expect(onUpdateFloor).toHaveBeenLastCalledWith('floor-1', { height: 2, heightUserOverride: true });
  });

  it('types a floor zone that keeps the ceiling height, and an emptied one goes back to the default', () => {
    const onUpdateFloor = vi.fn();
    const zoned = [{ ...floors[0]!, floorZone: 0.35 }, floors[1]!];
    render(
      <FloorPickerDropdown
        currentFloorZ={0}
        floors={floors}
        elementsById={elementsById}
        onSelectFloor={vi.fn()}
        onAddFloor={vi.fn()}
        onDeleteFloor={vi.fn()}
        onUpdateFloor={onUpdateFloor}
      />,
    );
    fireEvent.click(screen.getByRole('button', { description: 'Current floor' }));
    const zone = screen.getByLabelText('Floor zone for F1: Ground in metres');
    fireEvent.change(zone, { target: { value: '0.35' } });
    fireEvent.blur(zone);
    // The store keeps the 2.15 m ceiling: the walls under the floor take the new zone.
    expect(onUpdateFloor).toHaveBeenLastCalledWith('floor-0', { floorZone: 0.35 });
    cleanup();
    const zonedWalls = { ...elementsById, wall0: { ...elementsById.wall0, height: 2.5 } };
    render(
      <FloorPickerDropdown
        currentFloorZ={0}
        floors={zoned}
        elementsById={zonedWalls}
        onSelectFloor={vi.fn()}
        onAddFloor={vi.fn()}
        onDeleteFloor={vi.fn()}
        onUpdateFloor={onUpdateFloor}
      />,
    );
    fireEvent.click(screen.getByRole('button', { description: 'Current floor' }));
    expect(screen.getByLabelText('Ceiling height for F1: Ground in metres')).toHaveAttribute('placeholder', '2.15');
    const typed = screen.getByLabelText('Floor zone for F1: Ground in metres');
    expect(typed).toHaveValue('0.35');
    fireEvent.change(typed, { target: { value: '' } });
    fireEvent.blur(typed);
    expect(onUpdateFloor).toHaveBeenLastCalledWith('floor-0', { floorZone: undefined });
  });

  it('shows an existing building\'s floor zone as fixed', () => {
    render(
        <FloorPickerDropdown
          existingBuilding
          currentFloorZ={0}
          floors={[{ ...floors[0]!, floorZone: 0.35 }, floors[1]!]}
          elementsById={elementsById}
          onSelectFloor={vi.fn()}
          onAddFloor={vi.fn()}
          onDeleteFloor={vi.fn()}
          onUpdateFloor={vi.fn()}
        />,
    );
    fireEvent.click(screen.getByRole('button', { description: 'Current floor' }));
    // HEM:EPC takes the converter's floor zone; a typed one is not read.
    expect(screen.getByRole('status', { name: 'Floor zone for F1: Ground in metres' })).toHaveTextContent('0.25');
    expect(screen.getByLabelText('Ceiling height for F1: Ground in metres')).toHaveAttribute('placeholder', '2.15');
  });

  it('shows no floor zone under a roof, and no number before the floor zone is known', () => {
    // A bungalow: the ground wall, and a roof on level 1 in place of F2.
    const roofed = { wall0: elementsById.wall0, floor1: elementFixture({ ...elementsById.floor1, name: 'Roof', type: 'BuildingElementOpaque', pitch: 35 }) };
    render(
      <FloorPickerDropdown currentFloorZ={0} floors={floors} elementsById={roofed} onSelectFloor={vi.fn()}
        onAddFloor={vi.fn()} onDeleteFloor={vi.fn()} onUpdateFloor={vi.fn()} />,
    );
    fireEvent.click(screen.getByRole('button', { description: 'Current floor' }));
    // A roof on level 1 is not a floor: F1's walls run to its ceiling.
    expect(screen.getByLabelText('Ceiling height for F1: Ground in metres')).toHaveAttribute('placeholder', '2.4');
    expect(screen.queryByLabelText('Floor zone for F1: Ground in metres')).not.toBeInTheDocument();
    cleanup();
    setFabricPresetRules(null);
    try {
      render(
        <FloorPickerDropdown currentFloorZ={0} floors={floors} elementsById={elementsById} onSelectFloor={vi.fn()}
          onAddFloor={vi.fn()} onDeleteFloor={vi.fn()} onUpdateFloor={vi.fn()} />,
      );
      fireEvent.click(screen.getByRole('button', { description: 'Current floor' }));
      expect(screen.getByLabelText('Floor zone for F1: Ground in metres')).not.toHaveAttribute('placeholder', '0.25');
      expect(screen.getByLabelText('Ceiling height for F1: Ground in metres')).not.toHaveAttribute('placeholder', '2.15');
    } finally {
      setFabricPresetRules(fakeFabricPresetRules);
    }
  });

  it('offers "Copy of F2" for the storey above, and only Empty under a roof', () => {
    const onCopyFloor = vi.fn();
    const props = {
      currentFloorZ: 0,
      floors,
      onSelectFloor: vi.fn(),
      onAddFloor: vi.fn(),
      onDeleteFloor: vi.fn(),
      onCopyFloor,
    };
    const { unmount } = render(<FloorPickerDropdown {...props} elementsById={elementsById} />);
    fireEvent.click(screen.getByRole('button', { description: 'Current floor' }));
    // One short line, so it does not wrap in the picker.
    expect(screen.getByText('Copies walls, windows and doors.')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Copy of F2' }));
    expect(onCopyFloor).toHaveBeenCalledWith(1, 2);
    unmount();

    const roof = {
      id: 'roof', name: 'Roof', type: 'BuildingElementOpaque' as const, width: 4, height: 4, area: 16, pitch: 35, base_height: 4.8,
      coordinates: [{ x: 0, y: -1, z: 1 }, { x: 4, y: -1, z: 1 }, { x: 4, y: 4, z: 1 }], parent_element: null,
    };
    render(<FloorPickerDropdown {...props} elementsById={{ ...elementsById, roof }} />);
    fireEvent.click(screen.getByRole('button', { description: 'Current floor' }));
    expect(screen.getByRole('button', { name: 'Empty' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Copy of/ })).toBeNull();
  });

  it('edits F1 base height directly', () => {
    const onUpdateFloor = vi.fn();

    render(
      <FloorPickerDropdown
        currentFloorZ={0}
        floors={floors}
        elementsById={elementsById}
        onSelectFloor={vi.fn()}
        onAddFloor={vi.fn()}
        onDeleteFloor={vi.fn()}
        onUpdateFloor={onUpdateFloor}
      />,
    );

    fireEvent.click(screen.getByRole('button', { description: 'Current floor' }));
    const input = screen.getByLabelText('Base height for F1: Ground in metres');
    expect(input).not.toBeDisabled();
    fireEvent.change(input, { target: { value: '0.3' } });
    fireEvent.blur(input);

    expect(onUpdateFloor).toHaveBeenCalledWith('floor-0', {
      baseHeight: 0.3,
      baseHeightUserOverride: true,
    });
  });

  it('edits F2 base height directly', () => {
    const onUpdateFloor = vi.fn();

    render(
      <FloorPickerDropdown
        currentFloorZ={0}
        floors={floors}
        elementsById={elementsById}
        onSelectFloor={vi.fn()}
        onAddFloor={vi.fn()}
        onDeleteFloor={vi.fn()}
        onUpdateFloor={onUpdateFloor}
      />,
    );

    fireEvent.click(screen.getByRole('button', { description: 'Current floor' }));
    const input = screen.getByLabelText('Base height for F2 in metres');
    fireEvent.change(input, { target: { value: '2.7' } });
    fireEvent.blur(input);

    expect(onUpdateFloor).toHaveBeenCalledWith('floor-1', {
      baseHeight: 2.7,
      baseHeightUserOverride: true,
    });
  });

  it('shows F1 Ground before any floor record exists', () => {
    const onEnsureFloorForZ = vi.fn(() => 'floor-0');
    const onUpdateFloor = vi.fn();

    render(
      <FloorPickerDropdown
        currentFloorZ={0}
        floors={[]}
        elementsById={{}}
        onSelectFloor={vi.fn()}
        onAddFloor={vi.fn()}
        onDeleteFloor={vi.fn()}
        onUpdateFloor={onUpdateFloor}
        onEnsureFloorForZ={onEnsureFloorForZ}
      />,
    );

    fireEvent.click(screen.getByRole('button', { description: 'Current floor' }));

    expect(screen.getByRole('option', { name: /F1: Ground/i })).toBeInTheDocument();
    const input = screen.getByRole('textbox', { name: /Base height for F1: Ground/i });
    fireEvent.change(input, { target: { value: '0.2' } });
    fireEvent.blur(input);
    expect(onEnsureFloorForZ).toHaveBeenCalledWith(0);
    expect(onUpdateFloor).toHaveBeenCalledWith('floor-0', {
      baseHeight: 0.2,
      baseHeightUserOverride: true,
    });
    expect(screen.queryByText('No floors yet.')).toBeNull();
  });

  it('displays and edits basement base height directly', () => {
    const onUpdateFloor = vi.fn();
    const floorsWithBasement = [
      { id: 'floor-b1', name: '-1', zIndex: -1, height: 2.4, isRoofSpace: false },
      ...floors,
    ];
    const elementsWithBasement: Record<string, Element> = {
      ...elementsById,
      wallB: elementFixture({
        id: 'wallB',
        name: 'Basement wall',
        type: 'BuildingElementOpaque',
        floorId: 'floor-b1',
        coordinates: [{ x: 0, y: 0, z: -1 }, { x: 2, y: 0, z: -1 }],
        height: 2.4,
        zoneId: 'zone-1',
        parent_element: null,
      }),
    };

    render(
      <FloorPickerDropdown
        currentFloorZ={0}
        floors={floorsWithBasement}
        elementsById={elementsWithBasement}
        onSelectFloor={vi.fn()}
        onAddFloor={vi.fn()}
        onDeleteFloor={vi.fn()}
        onUpdateFloor={onUpdateFloor}
      />,
    );

    fireEvent.click(screen.getByRole('button', { description: 'Current floor' }));
    const input = screen.getByLabelText('Base height for F0: Basement 1 in metres');
    expect(input).toHaveAttribute('type', 'text');
    expect(input).toHaveAttribute('placeholder', '-2.4');
    expect(input).not.toBeDisabled();

    fireEvent.change(input, { target: { value: '-2.7' } });
    fireEvent.blur(input);

    expect(onUpdateFloor).toHaveBeenCalledWith('floor-b1', {
      baseHeight: -2.7,
      baseHeightUserOverride: true,
    });
  });

  it('flags the floor picker when validation finds an overlap or separation warning', () => {
    const getElementValidation = vi.fn((element: Element): ValidationResult => ({
      hasIssues: false,
      issues: [],
      hasWarnings: element.id === 'wall1',
      warnings:
        element.id === 'wall1'
          ? [
              {
                message: 'The top of this wall does not meet the walls of the storey above. Change the height of this wall to reach the base of the storey above.',
                fieldKey: 'floor_stack',
                source: 'geometry',
              },
            ]
          : [],
    }));

    render(
      <FloorPickerDropdown
        currentFloorZ={0}
        floors={floors}
        elementsById={elementsById}
        onSelectFloor={vi.fn()}
        onAddFloor={vi.fn()}
        onDeleteFloor={vi.fn()}
        getElementValidation={getElementValidation}
      />,
    );

    // The dot is available on the closed picker button and remains attached to the affected row
    // when the picker is opened.
    expect(screen.getByTitle('Walls of this storey and the next do not meet. Change the height or base height of each wall with a warning.')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { description: 'Current floor' }));
    expect(screen.getAllByTitle('Walls of this storey and the next do not meet. Change the height or base height of each wall with a warning.')).toHaveLength(2);
  });

  it('does not render base inputs when onUpdateFloor is not provided', () => {
    render(
      <FloorPickerDropdown
        currentFloorZ={0}
        floors={floors}
        elementsById={elementsById}
        onSelectFloor={vi.fn()}
        onAddFloor={vi.fn()}
        onDeleteFloor={vi.fn()}
      />,
    );

    fireEvent.click(screen.getByRole('button', { description: 'Current floor' }));
    expect(screen.queryByLabelText('Base height for F1: Ground in metres')).toBeNull();
  });

  it('confirms floor deletion before calling the delete handler', () => {
    const onDeleteFloor = vi.fn();

    render(
      <FloorPickerDropdown
        currentFloorZ={0}
        floors={floors}
        elementsById={elementsById}
        onSelectFloor={vi.fn()}
        onAddFloor={vi.fn()}
        onDeleteFloor={onDeleteFloor}
      />,
    );

    fireEvent.click(screen.getByRole('button', { description: 'Current floor' }));
    fireEvent.click(screen.getByLabelText('Delete F2'));
    // Undo brings a deleted floor back: the dialog does not say it cannot be undone.
    expect(screen.queryByText('This action cannot be undone.')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Delete' }));

    expect(onDeleteFloor).toHaveBeenCalledWith('floor-1');
  });

  it('the delete confirmation counts what the delete removes, including a hosted part on another floor', () => {
    const hosted: Record<string, Element> = {
      ...elementsById,
      window0: elementFixture({
        id: 'window0', name: 'Ground window', type: 'BuildingElementTransparent', floorId: 'floor-0',
        coordinates: [{ x: 0, y: 0, z: 0 }, { x: 1, y: 0, z: 0 }], zoneId: 'zone-1', parent_element: 'First wall',
      }),
    };
    render(
      <FloorPickerDropdown
        currentFloorZ={0}
        floors={floors}
        elementsById={hosted}
        onSelectFloor={vi.fn()}
        onAddFloor={vi.fn()}
        onDeleteFloor={vi.fn()}
      />,
    );

    fireEvent.click(screen.getByRole('button', { description: 'Current floor' }));
    fireEvent.click(screen.getByLabelText('Delete F2'));
    expect(screen.getByText(/This will also delete 6 elements on this floor/)).toBeTruthy();
    expect(screen.getByText('Ground window')).toBeTruthy();
  });
});

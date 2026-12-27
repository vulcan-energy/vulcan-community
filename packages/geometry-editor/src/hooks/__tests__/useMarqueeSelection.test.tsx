// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { act, renderHook } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type Konva from 'konva';

import {
  releaseSendsClick,
  roomFloorElementTypeForCanvasFloor,
  useMarqueeSelection,
  type UseMarqueeSelectionDeps,
} from '../useMarqueeSelection';

function renderOrthogonalRoom(currentFloorZ: number) {
  const createPlaceholderElement = vi.fn((_zoneId: string, elementType: string) => `${elementType}-id`);
  const updateElement = vi.fn();
  const deps: UseMarqueeSelectionDeps = {
    scale: 1,
    panOffset: { x: 0, y: 0 },
    canvasCenter: { x: 0, y: 0 },
    elementsById: {},
    elementIds: [],
    drawMode: 'orthogonal-room',
    setSelection: vi.fn(),
    setSelectedElementIds: vi.fn(),
    updateElement,
    currentFloorZ,
    floors: [{ id: `f${currentFloorZ}`, zIndex: currentFloorZ }],
    orthogonalRoomStart: { x: 0, y: 0 },
    orthogonalRoomEnd: { x: 4, y: 3 },
    setOrthogonalRoomStart: vi.fn(),
    setOrthogonalRoomEnd: vi.fn(),
    setDrawnRectangleRoom: vi.fn(),
    finalizeRoom: vi.fn(),
    createPlaceholderZone: vi.fn(() => 'new-zone'),
    createPlaceholderElement,
    drawElementType: 'BuildingElementOpaque',
    setDrawMode: vi.fn(),
    setCurrentFloorZ: vi.fn(),
    zones: [{ id: 'z1' }],
    snapRoomCorner: (world) => world,
  };
  const { result } = renderHook(() => useMarqueeSelection(deps));
  // A partial Konva event: the handler reads only the stage pointer position.
  const event = {
    target: {
      getStage: () => ({ getPointerPosition: () => ({ x: 20, y: 30 }) }),
    },
  } as unknown as Konva.KonvaEventObject<MouseEvent>;

  act(() => result.current.handleMarqueeEnd(event));
  return { createPlaceholderElement, updateElement };
}

describe('roomFloorElementTypeForCanvasFloor', () => {
  it('uses a walkable conditioned floor above ground and ground fabric at or below ground', () => {
    expect(roomFloorElementTypeForCanvasFloor(1)).toBe('BuildingElementAdjacentConditionedSpace');
    expect(roomFloorElementTypeForCanvasFloor(0)).toBe('BuildingElementGround');
    expect(roomFloorElementTypeForCanvasFloor(-1)).toBe('BuildingElementGround');
  });
});

describe('useMarqueeSelection orthogonal-room floor creation', () => {
  it('creates a pitch-180 conditioned floor on z=1', () => {
    const { createPlaceholderElement, updateElement } = renderOrthogonalRoom(1);

    expect(createPlaceholderElement).toHaveBeenLastCalledWith(
      'z1',
      'BuildingElementAdjacentConditionedSpace',
    );
    expect(updateElement).toHaveBeenLastCalledWith(
      'BuildingElementAdjacentConditionedSpace-id',
      expect.objectContaining({ pitch: 180 }),
    );
  });

  it('keeps BuildingElementGround on z=0', () => {
    const { createPlaceholderElement, updateElement } = renderOrthogonalRoom(0);

    expect(createPlaceholderElement).toHaveBeenLastCalledWith('z1', 'BuildingElementGround');
    expect(updateElement).toHaveBeenLastCalledWith(
      'BuildingElementGround-id',
      expect.not.objectContaining({ pitch: 180 }),
    );
  });
});

describe('useMarqueeSelection release off the canvas', () => {
  it('ends a box whose button is released outside the stage', () => {
    const { result } = renderHook(() => useMarqueeSelection({
      scale: 1, panOffset: { x: 0, y: 0 }, canvasCenter: { x: 0, y: 0 }, elementsById: {}, elementIds: [], drawMode: 'none',
      setSelection: vi.fn(), setSelectedElementIds: vi.fn(), updateElement: vi.fn(), currentFloorZ: 0, floors: [],
      orthogonalRoomStart: null, orthogonalRoomEnd: null, setOrthogonalRoomStart: vi.fn(), setOrthogonalRoomEnd: vi.fn(),
      setDrawnRectangleRoom: vi.fn(), finalizeRoom: vi.fn(), createPlaceholderZone: vi.fn(), createPlaceholderElement: vi.fn(),
      drawElementType: 'BuildingElementOpaque', setDrawMode: vi.fn(), setCurrentFloorZ: vi.fn(), zones: [],
    } as unknown as UseMarqueeSelectionDeps));
    act(() => result.current.setMarqueeSelection({ isActive: true, startX: 1, startY: 1, endX: 5, endY: 5 } as never));
    expect(result.current.marqueeSelection).not.toBeNull();
    act(() => { window.dispatchEvent(new MouseEvent('mouseup')); });
    expect(result.current.marqueeSelection).toBeNull();
  });
});

describe('releaseSendsClick', () => {
  it('is true on empty stage or on the pressed node, false on another shape', () => {
    const stage = { getStage: () => stage };
    const pressed = { getStage: () => stage };
    const other = { getStage: () => stage };
    expect(releaseSendsClick({ target: stage }, pressed)).toBe(true);
    expect(releaseSendsClick({ target: pressed }, pressed)).toBe(true);
    expect(releaseSendsClick({ target: other }, stage)).toBe(false);
  });
});

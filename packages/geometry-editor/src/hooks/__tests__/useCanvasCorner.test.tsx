// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { act, renderHook } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { Element, SpaceLabel } from '../../geometry/types';
import { useCanvasCorner } from '../useCanvasCorner';
import { useKeyboardShortcuts, type UseKeyboardShortcutsDeps } from '../useKeyboardShortcuts';

const at = (...points: [number, number][]) => points.map(([x, y]) => ({ x, y, z: 0 }));
const square = at([0, 0], [4, 0], [4, 4], [0, 4]);
const floor = { id: 'floor', name: 'Floor', type: 'BuildingElementGround', coordinates: square } as unknown as Element;
const windowLine = { id: 'window', name: 'Window 10', type: 'BuildingElementTransparent', coordinates: at([1, 0], [2, 0]) } as unknown as Element;
const label = { id: 'label', name: 'Bedroom', zoneId: 'z', coordinates: square } as unknown as SpaceLabel;

type View = { shown: string; drawn: boolean; floor: Element; label: SpaceLabel };

/** The corner and the keys, wired as the canvas wires them. */
function canvas() {
  const calls = { updateElement: vi.fn(), updateSpaceLabel: vi.fn(), deleteSelection: vi.fn(), deleteElementWithUndo: vi.fn() };
  const start: View = { shown: 'floor', drawn: true, floor, label };
  const { result, rerender } = renderHook((view: View) => {
    const elementsById = { floor: view.floor, window: windowLine };
    const spaceLabelsById = { label: view.label };
    const corner = useCanvasCorner(view.shown, () => view.drawn, elementsById, spaceLabelsById);
    const noop = () => undefined;
    useKeyboardShortcuts({
      ...calls, elementsById, spaceLabelsById, selection: null, selectedElementIds: [], drawMode: 'none',
      drawElementType: 'BuildingElementOpaque', hoverPoint: null,
      selectedVertex: corner.selectedVertex, setSelectedVertex: corner.setSelectedCorner,
      selectedSpaceLabelVertex: corner.selectedSpaceLabelVertex, setSelectedSpaceLabelVertex: corner.setSelectedCorner,
      setSelection: noop, clearElementSelection: noop, selectAllElements: noop, setMarqueeSelection: noop, setDrawMode: noop,
      setDrawPoints: noop, setDrawCursor: noop, setRoomWalls: noop, setRoomWallElements: noop, setOrthogonalRoomStart: noop,
      setOrthogonalRoomEnd: noop, resetDrawing: noop, undo: noop, redo: noop, moveSelectedElements: noop, setHoverPoint: noop,
      setScale: noop, setPanOffset: noop, setZenMode: noop, fitToView: noop,
    } as UseKeyboardShortcutsDeps);
    return corner;
  }, { initialProps: start });
  return {
    ...calls, result,
    show: (next: Partial<View>) => rerender({ ...start, ...next }),
    clickFloorCorner: (vertexIndex = 2) => act(() => result.current.setSelectedCorner({ elementId: 'floor', vertexIndex, pointCount: 4 })),
    clickLabelCorner: () => act(() => result.current.setSelectedCorner({ labelId: 'label', vertexIndex: 1, pointCount: 4 })),
    press: (key: string) => act(() => { window.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true })); }),
  };
}

describe.each(['Delete', 'Backspace'])('%s acts on what the canvas shows as selected', (key) => {
  it('removes the clicked corner once, then deletes the selection', () => {
    const c = canvas();
    c.clickFloorCorner();
    c.press(key);
    expect(c.updateElement).toHaveBeenCalledExactlyOnceWith('floor', { coordinates: [square[0], square[1], square[3]] });
    c.press(key);
    expect(c.updateElement).toHaveBeenCalledOnce();
    expect(c.deleteSelection).toHaveBeenCalledOnce();
  });

  it('keeps every corner after what the canvas shows changed, also when it comes back', () => {
    for (const back of [false, true]) {
      const c = canvas();
      c.clickFloorCorner();
      c.show({ shown: 'window' });
      if (back) c.show({ shown: 'floor' });
      expect(c.result.current.selectedVertex).toBeNull();
      c.press(key);
      expect(c.updateElement).not.toHaveBeenCalled();
      expect(c.deleteSelection).toHaveBeenCalledOnce();
    }
  });

  it('has no corner on an element whose corners are not shown (hidden, or several selected)', () => {
    const c = canvas();
    c.show({ shown: 'floor', drawn: false });
    c.clickFloorCorner();
    expect(c.result.current.selectedVertex).toBeNull();
    c.press(key);
    expect(c.updateElement).not.toHaveBeenCalled();
    expect(c.deleteElementWithUndo).not.toHaveBeenCalled();
    expect(c.deleteSelection).toHaveBeenCalledOnce();
  });

  it('forgets a corner when undo, redo or a new drawing gives the outline other points, and keeps one that only moved', () => {
    const c = canvas();
    c.clickFloorCorner();
    c.show({ floor: { ...floor, coordinates: at([0, 0], [2, 0], [4, 0], [4, 4], [0, 4]) } as Element });
    c.press(key);
    expect(c.updateElement).not.toHaveBeenCalled();
    expect(c.deleteSelection).toHaveBeenCalledOnce();

    const moved = canvas();
    moved.clickFloorCorner();
    const outline = at([0, 0], [4, 0], [5, 5], [0, 4]);
    moved.show({ floor: { ...floor, coordinates: outline } as Element });
    moved.press(key);
    expect(moved.updateElement).toHaveBeenCalledWith('floor', { coordinates: [outline[0], outline[1], outline[3]] });
  });

  it('holds one corner: the last one clicked, of an element or of a space label', () => {
    const c = canvas();
    c.clickFloorCorner();
    c.clickLabelCorner();
    c.press(key);
    expect(c.updateElement).not.toHaveBeenCalled();
    expect(c.updateSpaceLabel).toHaveBeenCalledExactlyOnceWith('label', { coordinates: [square[0], square[2], square[3]] });
    c.clickLabelCorner();
    c.show({ shown: 'window' });
    c.press(key);
    expect(c.updateSpaceLabel).toHaveBeenCalledOnce();
    expect(c.deleteSelection).toHaveBeenCalledOnce();
  });
});

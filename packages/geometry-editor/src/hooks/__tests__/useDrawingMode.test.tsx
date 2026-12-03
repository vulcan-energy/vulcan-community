// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { act, renderHook } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { CANVAS_CONSTANTS } from '../../lib/canvasConstants';
import { useDrawingMode } from '../useDrawingMode';
import { createGeometryStore, GeometryStoreProvider } from '../../stores/geometryStore';
import { createElement, type ReactNode } from 'react';

describe('useDrawingMode', () => {
  it('goes back to the default draw type when another document opens (New Model), so Room is offered again', () => {
    const store = createGeometryStore({ defaultDefaultsPath: null });
    const { result, rerender } = renderHook(() => useDrawingMode(), {
      wrapper: ({ children }: { children: ReactNode }) => createElement(GeometryStoreProvider, { store }, children),
    });
    act(() => {
      result.current.setDrawElementType('ContextShading');
      result.current.setDrawMode('polygon');
      result.current.setRoomWalls([{ x: 0, y: 0 }]);
      result.current.setRoomWallElements(['w']);
      result.current.setOrthogonalRoomStart({ x: 0, y: 0 });
      result.current.setOrthogonalRoomEnd({ x: 1, y: 1 });
      result.current.pendingHostElementCreationRef.current = { prefill: { name: 'x' } };
    });
    // A re-render of the same document keeps the type.
    rerender();
    expect(result.current.drawElementType).toBe('ContextShading');
    act(() => store.getState().clearAll());
    expect(result.current.drawElementType).toBe(CANVAS_CONSTANTS.DEFAULTS.DRAW_ELEMENT_TYPE);
    expect(result.current.drawMode).toBe('none');
    // The whole drawing in progress goes, as resetDrawing does.
    expect(result.current.roomWalls).toEqual([]);
    expect(result.current.roomWallElements).toEqual([]);
    expect(result.current.orthogonalRoomStart).toBeNull();
    expect(result.current.orthogonalRoomEnd).toBeNull();
    expect(result.current.pendingHostElementCreationRef.current).toBeNull();
  });

  it('a tip clears when the draw type changes within one draw mode', () => {
    const store = createGeometryStore({ defaultDefaultsPath: null });
    const { result } = renderHook(() => useDrawingMode(), {
      wrapper: ({ children }: { children: ReactNode }) => createElement(GeometryStoreProvider, { store }, children),
    });
    act(() => {
      result.current.setDrawElementType('ContextShading');
      result.current.setDrawMode('polygon');
      result.current.setDrawingTooltip({ visible: true, text: 'Refused', position: { x: 1, y: 1 } });
    });
    act(() => result.current.setDrawElementType('ContextShading'));
    expect(result.current.drawingTooltip.visible).toBe(true);
    act(() => result.current.setDrawElementType('OnSiteGeneration'));
    expect(result.current.drawingTooltip.visible).toBe(false);
  });
});

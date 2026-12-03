// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { renderHook } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { Element } from '../../geometry/types';
import {
  useKeyboardShortcuts,
  type UseKeyboardShortcutsDeps,
} from '../useKeyboardShortcuts';
import { DEVELOPMENT_CONTEXT_SHADING_META_KEY, movableSelection } from '../../lib/developmentContextShading';

function buildDeps(overrides: Partial<UseKeyboardShortcutsDeps> = {}): UseKeyboardShortcutsDeps {
  return {
    setSelection: vi.fn(),
    clearElementSelection: vi.fn(),
    selectAllElementsOnCurrentFloor: vi.fn(),
    setMarqueeSelection: vi.fn(),
    drawMode: 'none',
    drawElementType: 'BuildingElementOpaque',
    setDrawMode: vi.fn(),
    setDrawPoints: vi.fn(),
    setDrawCursor: vi.fn(),
    setRoomWalls: vi.fn(),
    setRoomWallElements: vi.fn(),
    setOrthogonalRoomStart: vi.fn(),
    setOrthogonalRoomEnd: vi.fn(),
    resetDrawing: vi.fn(),
    undo: vi.fn(),
    redo: vi.fn(),
    canUndo: false,
    canRedo: false,
    selection: null,
    selectedElementIds: [],
    elementsById: {},
    updateElement: vi.fn(),
    hoverPoint: null,
    setHoverPoint: vi.fn(),
    selectedVertex: null,
    setSelectedVertex: vi.fn(),
    setScale: vi.fn(),
    setPanOffset: vi.fn(),
    setZenMode: vi.fn(),
    fitToView: vi.fn(),
    deleteSelection: vi.fn(),
    deleteElementWithUndo: vi.fn(),
    ...overrides,
  };
}

const press = (key: string) =>
  window.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }));

describe('useKeyboardShortcuts global element selection', () => {
  it('routes virtual selection deletion before physical elements and respects modal/input guards', () => {
    const tryDeleteVirtualSelection = vi.fn(() => true);
    const deps = buildDeps({ tryDeleteVirtualSelection,
      selection: { type: 'element', id: 'wall' },
      elementsById: { wall: { id: 'wall', name: 'Wall', type: 'BuildingElementOpaque', coordinates: [] } as unknown as Element },
    });
    renderHook(() => useKeyboardShortcuts(deps));
    press('Delete');
    expect(tryDeleteVirtualSelection).toHaveBeenCalledOnce();
    expect(deps.deleteSelection).not.toHaveBeenCalled();
    const modal = document.createElement('div');
    modal.dataset.suppressCanvasKeyboard = '';
    document.body.append(modal);
    press('Backspace');
    expect(tryDeleteVirtualSelection).toHaveBeenCalledOnce();
    modal.remove();
    const input = document.createElement('input');
    document.body.append(input);
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Backspace', bubbles: true }));
    expect(tryDeleteVirtualSelection).toHaveBeenCalledOnce();
    input.remove();
  });
  it.each([
    'WaterPipework',
    'Appliance',
    'HotWaterDemand',
    'ContextShading',
    'MechanicalVentilation',
    'CombustionAppliances',
    'Vents',
    'MechanicalVentilationDuctwork',
    'MechanicalVentilationTerminal',
    'OnSiteGeneration',
    'ElectricBattery',
    'System',
  ])('deletes %s', (type) => {
    const deleteSelection = vi.fn();
    const element = {
      id: `${type}-1`,
      name: type,
      type,
      coordinates: [{ x: 0, y: 0, z: 0 }],
    } as Element;

    renderHook(() =>
      useKeyboardShortcuts(buildDeps({
        selection: { type: 'global', id: element.id },
        elementsById: { [element.id]: element },
        deleteSelection,
      })),
    );

    press('Delete');

    expect(deleteSelection).toHaveBeenCalledOnce();
  });

  it('inserts a vertex into selected Context Shading polygons', () => {
    const updateElement = vi.fn();
    const setHoverPoint = vi.fn();
    const element = {
      id: 'ContextShading-1',
      name: 'Context Shading',
      type: 'ContextShading',
      coordinates: [
        { x: 0, y: 0, z: 0 },
        { x: 4, y: 0, z: 0 },
        { x: 4, y: 3, z: 0 },
        { x: 0, y: 3, z: 0 },
      ],
    } as Element;

    renderHook(() =>
      useKeyboardShortcuts(buildDeps({
        selection: { type: 'global', id: element.id },
        elementsById: { [element.id]: element },
        hoverPoint: { x: 2, y: 0, insertIndex: 1 },
        updateElement,
        setHoverPoint,
      })),
    );

    press('s');

    expect(updateElement).toHaveBeenCalledWith(element.id, {
      coordinates: [
        { x: 0, y: 0, z: 0 },
        { x: 2, y: 0, z: 0 },
        { x: 4, y: 0, z: 0 },
        { x: 4, y: 3, z: 0 },
        { x: 0, y: 3, z: 0 },
      ],
    });
    expect(setHoverPoint).toHaveBeenCalledWith(null);
  });
});

describe('temporary suggestion preview keyboard ownership', () => {
  it('preserves the suspended draft and selection while allowing undo and zoom', () => {
    const deps = buildDeps({
      geometryEditingSuspended: true, drawMode: 'tb-plan-line', drawElementType: 'ThermalBridgeLinear',
      canUndo: true, selectedElementIds: ['bridge'], tryPopLastDrawPoint: vi.fn(() => true),
    });
    renderHook(() => useKeyboardShortcuts(deps));
    for (const key of ['s', 'v', 'l', 'Backspace', 'Delete', 'ArrowLeft']) press(key);
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    expect(deps.setDrawMode).not.toHaveBeenCalled();
    expect(deps.tryPopLastDrawPoint).not.toHaveBeenCalled();
    expect(deps.updateElement).not.toHaveBeenCalled();
    expect(deps.resetDrawing).not.toHaveBeenCalled();
    press('+');
    expect(deps.setScale).toHaveBeenCalledOnce();
    press('0');
    expect(deps.fitToView).toHaveBeenCalledOnce();
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'z', ctrlKey: true, bubbles: true }));
    expect(deps.undo).toHaveBeenCalledOnce();
  });
});

describe('shape shortcut for the current draw mode mid-draft', () => {
  it.each([
    ['L', 'tb-plan-line', 'MechanicalVentilationDuctwork'], // Shift+L mid-duct
    ['l', 'tb-plan-line', 'WaterPipework'],
    ['s', 'tb-slope-line', 'ThermalBridgeLinear'],
    ['p', 'polygon', 'BuildingElementOpaque'],
  ] as const)('%s in %s mid-draft keeps the mode and the draft', (key, drawMode, drawElementType) => {
    const deps = buildDeps({ drawMode, drawElementType, drawDraftInProgress: true });
    renderHook(() => useKeyboardShortcuts(deps));
    press(key);
    expect(deps.setDrawMode).not.toHaveBeenCalled();
    expect(deps.setDrawPoints).not.toHaveBeenCalled();
  });

  it('toggles drawing off when idle', () => {
    const deps = buildDeps({ drawMode: 'tb-plan-line', drawElementType: 'MechanicalVentilationDuctwork' });
    renderHook(() => useKeyboardShortcuts(deps));
    press('l');
    expect(deps.setDrawMode).toHaveBeenCalledWith('none');
  });
});

describe('Delete and Backspace never do nothing silently', () => {
  const line = { id: 'wall-1', name: 'Wall', type: 'BuildingElementOpaque',
    coordinates: [{ x: 0, y: 0, z: 0 }, { x: 4, y: 0, z: 0 }] } as Element;

  it.each(['Delete', 'Backspace'])('%s on a point a line needs deletes that line only, even within a larger selection', (key) => {
    const other = { ...line, id: 'wall-2', name: 'Wall 2' } as Element;
    const deleteSelection = vi.fn();
    const deleteElementWithUndo = vi.fn();
    const updateElement = vi.fn();
    const setSelectedVertex = vi.fn();
    renderHook(() => useKeyboardShortcuts(buildDeps({
      selection: { type: 'element', id: line.id },
      selectedElementIds: [line.id, other.id],
      elementsById: { [line.id]: line, [other.id]: other },
      selectedVertex: { elementId: line.id, vertexIndex: 1 },
      deleteSelection, deleteElementWithUndo, updateElement, setSelectedVertex,
    })));
    press(key);
    expect(updateElement).not.toHaveBeenCalled();
    expect(deleteSelection).not.toHaveBeenCalled();
    expect(deleteElementWithUndo).toHaveBeenCalledExactlyOnceWith(line.id);
    expect(setSelectedVertex).toHaveBeenCalledWith(null);
  });

  it('still removes a point a polygon can lose', () => {
    const polygon = { ...line, id: 'floor-1', type: 'BuildingElementGround',
      coordinates: [{ x: 0, y: 0, z: 0 }, { x: 4, y: 0, z: 0 }, { x: 4, y: 4, z: 0 }, { x: 0, y: 4, z: 0 }] } as Element;
    const deleteSelection = vi.fn();
    const updateElement = vi.fn();
    renderHook(() => useKeyboardShortcuts(buildDeps({
      selection: { type: 'element', id: polygon.id },
      elementsById: { [polygon.id]: polygon },
      selectedVertex: { elementId: polygon.id, vertexIndex: 2 },
      deleteSelection, updateElement,
    })));
    press('Backspace');
    expect(updateElement).toHaveBeenCalledWith(polygon.id, { coordinates: [polygon.coordinates![0], polygon.coordinates![1], polygon.coordinates![3]] });
    expect(deleteSelection).not.toHaveBeenCalled();
  });

  it('Backspace in a draw tool with no points leaves the tool, as Escape does', () => {
    const resetDrawing = vi.fn();
    const deleteSelection = vi.fn();
    renderHook(() => useKeyboardShortcuts(buildDeps({
      drawMode: 'line', drawDraftInProgress: false, tryPopLastDrawPoint: () => false, resetDrawing, deleteSelection,
    })));
    press('Backspace');
    expect(resetDrawing).toHaveBeenCalledOnce();
    expect(deleteSelection).not.toHaveBeenCalled();
  });

  it('Backspace in a draw tool removes the last point first, and keeps a draft it cannot shorten', () => {
    const resetDrawing = vi.fn();
    const { rerender } = renderHook((props: { pop: boolean; draft: boolean }) => useKeyboardShortcuts(buildDeps({
      drawMode: 'dormer', drawDraftInProgress: props.draft, tryPopLastDrawPoint: () => props.pop, resetDrawing,
    })), { initialProps: { pop: true, draft: true } });
    press('Backspace');
    rerender({ pop: false, draft: true });
    press('Backspace');
    expect(resetDrawing).not.toHaveBeenCalled();
  });
});

describe('arrow-key nudge', () => {
  const wall = (id: string, extra_json?: Record<string, unknown>) =>
    ({ id, name: id, type: 'BuildingElementOpaque', coordinates: [{ x: 0, y: 0, z: 0 }, { x: 1, y: 0, z: 0 }], extra_json }) as unknown as Element;
  const bay = (role: string) => ({ hemie_bundle: { kind: 'bay', bundle_id: 'bay-1', role, host_wall: 'W' } });

  it('moves a whole part, and not one of its walls alone', () => {
    const elementsById = { front: wall('front', bay('front-wall')), left: wall('left', bay('left-wall')) };
    const one = buildDeps({ selectedElementIds: ['front'], elementsById });
    const { unmount } = renderHook(() => useKeyboardShortcuts(one));
    press('ArrowLeft');
    expect(one.updateElement).not.toHaveBeenCalled();
    unmount();
    const whole = buildDeps({ selectedElementIds: ['front', 'left'], elementsById });
    renderHook(() => useKeyboardShortcuts(whole));
    press('ArrowLeft');
    expect(whole.updateElement).toHaveBeenCalledTimes(2);
  });

  it('leaves a copy from another plot where it is, in a nudge and in a group-centre drag', () => {
    const copy = { ...wall('copy'), type: 'ContextShading', extra_json: { [DEVELOPMENT_CONTEXT_SHADING_META_KEY]: { version: 1, projectId: 'site', activeStem: 'plot-2', sourceStem: 'plot-1' } } } as unknown as Element;
    const elementsById = { mine: wall('mine'), copy };
    const deps = buildDeps({ selectedElementIds: ['mine', 'copy'], elementsById });
    renderHook(() => useKeyboardShortcuts(deps));
    press('ArrowLeft');
    expect(deps.updateElement).toHaveBeenCalledTimes(1);
    expect(vi.mocked(deps.updateElement).mock.calls[0]![0]).toBe('mine');
    // The group-centre handle moves these, and only these.
    expect(movableSelection(['mine', 'copy'], elementsById).map((element) => element.id)).toEqual(['mine']);
  });
});

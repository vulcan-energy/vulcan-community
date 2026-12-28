// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { useState, useRef, useCallback, useEffect } from 'react';
import { CANVAS_CONSTANTS } from '../lib/canvasConstants';
import { useGeometryStoreApi } from '../stores/geometryStore';
import type { ElementType } from '../geometry/types';
import type { RectangleRoomSide } from '../lib/rectangleRoomSize';
import type { GeometryCanvasLiveEdit } from '../components/canvas/canvasInteractionSession';
import type { DrawingPreviewSignal } from '../components/canvas/drawingPreviewSignal';
import type { RectBounds } from '../lib/labelUtils';

export type DrawMode =
  | 'none'
  | 'line'
  | 'tb-plan-line'
  | 'tb-vertical-line'
  | 'tb-slope-line'
  | 'polygon'
  | 'space-label-polygon'
  | 'point'
  | 'room'
  | 'orthogonal-room'
  | 'sloped-polygon'
  | 'dormer'
  | 'bay'
  | 'conservatory'
  | 'split-wall'
  | 'roof'
  // An external door: a line on an external wall, hosted by that wall.
  | 'door';

/**
 * The rectangle room just drawn: its walls and floor, and the size badge being typed in, if any.
 * Its badges show while exactly these elements stay selected.
 */
export type DrawnRectangleRoomState = {
  roomElementIds: string[];
  /** `typed`: the user changed the shown value; until then the drawn size stays, not its rounding. */
  editor: { side: RectangleRoomSide; value: string; typed: boolean; error: boolean } | null;
} | null;

export type PendingHostElementCreation = Readonly<{
  prefill?: Readonly<Record<string, unknown>>;
  onCreated?: (elementId: string) => void | Promise<void>;
}>;

/** A tip on the canvas after a click the tool refused, at a canvas position. */
/** `avoid`: a box on screen the message keeps clear of, as of a panel (the chip a refusal is about). */
export type DrawingTip = { visible: boolean; text: string; position: { x: number; y: number }; avoid?: RectBounds };
export const HIDDEN_DRAWING_TIP: DrawingTip = { visible: false, text: '', position: { x: 0, y: 0 } };

export function useDrawingMode() {
  const [drawModeInternal, setDrawModeInternal] = useState<DrawMode>('none');
  const drawModeRef = useRef<DrawMode>('none');
  const pendingHostElementCreationRef = useRef<PendingHostElementCreation | null>(null);
  // A tip belongs to the tool and storey it was shown on: Escape, another tool or another storey clears it.
  const [drawingTooltip, setDrawingTooltip] = useState<DrawingTip>(HIDDEN_DRAWING_TIP);
  const hideDrawingTooltip = useCallback(() => setDrawingTooltip((prev) => (prev.visible ? HIDDEN_DRAWING_TIP : prev)), []);

  const setDrawMode = useCallback((newMode: DrawMode) => {
    if (newMode !== drawModeRef.current) hideDrawingTooltip();
    drawModeRef.current = newMode;
    setDrawModeInternal(newMode);
    if (newMode === 'none') {
      pendingHostElementCreationRef.current = null;
    }
  }, [hideDrawingTooltip]);

  const drawMode = drawModeInternal;

  const [drawElementType, setDrawElementTypeState] = useState<ElementType>(CANVAS_CONSTANTS.DEFAULTS.DRAW_ELEMENT_TYPE);
  const drawElementTypeRef = useRef<ElementType>(CANVAS_CONSTANTS.DEFAULTS.DRAW_ELEMENT_TYPE);
  // Another draw type is another tool: its tip goes, as with another draw mode.
  const setDrawElementType = useCallback((next: ElementType) => {
    if (next !== drawElementTypeRef.current) hideDrawingTooltip();
    drawElementTypeRef.current = next;
    setDrawElementTypeState(next);
  }, [hideDrawingTooltip]);
  const [drawPoints, setDrawPoints] = useState<Array<{ x: number; y: number }>>([]);
  const [drawCursor, setDrawCursor] = useState<{ x: number; y: number } | null>(null);
  const [drawAngleSnapped, setDrawAngleSnapped] = useState(false);
  const drawSnapTargetRef = useRef<{ x: number; y: number } | null>(null);

  const [roomWalls, setRoomWalls] = useState<Array<{ x: number; y: number }>>([]);
  const [roomWallElements, setRoomWallElements] = useState<string[]>([]);

  const [orthogonalRoomStart, setOrthogonalRoomStart] = useState<{ x: number; y: number } | null>(null);
  const [orthogonalRoomEnd, setOrthogonalRoomEnd] = useState<{ x: number; y: number } | null>(null);
  const [drawnRectangleRoom, setDrawnRectangleRoom] = useState<DrawnRectangleRoomState>(null);

  // Element preset state – selected preset filename ('' = none) and its loaded data
  const [drawPreset, setDrawPreset] = useState<string>('');
  const [drawPresetData, setDrawPresetData] = useState<Record<string, unknown> | null>(null);

  const resetDrawing = useCallback(() => {
    drawModeRef.current = 'none';
    setDrawModeInternal('none');
    hideDrawingTooltip();
    pendingHostElementCreationRef.current = null;
    setDrawPoints([]);
    setDrawCursor(null);
    setDrawAngleSnapped(false);
    if (drawSnapTargetRef.current !== null) {
      drawSnapTargetRef.current = null;
    }
    setRoomWalls([]);
    setRoomWallElements([]);
    setOrthogonalRoomStart(null);
    setOrthogonalRoomEnd(null);
    setDrawnRectangleRoom(null);
    setDrawPreset('');
    setDrawPresetData(null);
  }, [hideDrawingTooltip]);

  // Another document (New Model or a load bumps `canvasViewResetKey`): the whole drawing in
  // progress goes (resetDrawing) and the draw type is the default again.
  const geometryStore = useGeometryStoreApi();
  useEffect(() => geometryStore.subscribe((state, prev) => {
    if (state.canvasViewResetKey === prev.canvasViewResetKey) return;
    resetDrawing();
    setDrawElementType(CANVAS_CONSTANTS.DEFAULTS.DRAW_ELEMENT_TYPE);
  }), [geometryStore, resetDrawing, setDrawElementType]);
  useEffect(() => geometryStore.subscribe((state, prev) => {
    if (state.currentFloorZ !== prev.currentFloorZ) hideDrawingTooltip();
  }), [geometryStore, hideDrawingTooltip]);

  return {
    drawMode,
    setDrawMode,
    drawElementType,
    setDrawElementType,
    drawPoints,
    setDrawPoints,
    drawCursor,
    setDrawCursor,
    drawAngleSnapped,
    setDrawAngleSnapped,
    drawSnapTargetRef,
    roomWalls,
    setRoomWalls,
    roomWallElements,
    setRoomWallElements,
    orthogonalRoomStart,
    setOrthogonalRoomStart,
    orthogonalRoomEnd,
    setOrthogonalRoomEnd,
    drawnRectangleRoom,
    setDrawnRectangleRoom,
    pendingHostElementCreationRef,
    drawPreset,
    setDrawPreset,
    drawPresetData,
    setDrawPresetData,
    resetDrawing,
    drawingTooltip,
    setDrawingTooltip,
  };
}

/**
 * Reports a drawing in progress as live edits: its placed points (empty while
 * not drawing) and the snapped cursor, once per frame while they change; then
 * `end` when it finished into an element (`elementCount` grew since the last
 * point) or `cancel` when it was dropped. The editor offers no finish-or-cancel
 * signal (both go through the same reset), so a colleague's version adding
 * elements mid-draw can make a cancel read as an end: its ghost then holds
 * until the next version applies or 3 s pass.
 */
export function useLiveDrawReport(
  onLiveEdit: ((edit: GeometryCanvasLiveEdit) => void) | undefined,
  points: ReadonlyArray<{ x: number; y: number }>,
  previewSignal: DrawingPreviewSignal,
  elementCount: () => number,
): void {
  // The element count at the last point change; null while nothing is reported.
  const countAtPointRef = useRef<number | null>(null);
  useEffect(() => {
    if (!onLiveEdit) return;
    if (points.length === 0) {
      const before = countAtPointRef.current;
      countAtPointRef.current = null;
      if (before !== null) onLiveEdit({ kind: 'draw', phase: elementCount() > before ? 'end' : 'cancel' });
      return;
    }
    countAtPointRef.current = elementCount();
    const placed = points.map(({ x, y }) => [x, y] as const);
    let frame: number | null = null;
    const report = () => {
      frame = null;
      const cursor = previewSignal.getSnapshot().drawCursor;
      onLiveEdit({ kind: 'draw', phase: 'move', points: placed, ...(cursor ? { cursor: [cursor.x, cursor.y] as const } : {}) });
    };
    report();
    const unsubscribe = previewSignal.subscribe(() => {
      frame ??= requestAnimationFrame(report);
    });
    return () => {
      unsubscribe();
      if (frame !== null) cancelAnimationFrame(frame);
    };
  }, [elementCount, onLiveEdit, points, previewSignal]);
  // Unmounted (or the host's callback replaced) mid-drawing: nothing will end it.
  useEffect(() => () => {
    if (countAtPointRef.current === null) return;
    countAtPointRef.current = null;
    onLiveEdit?.({ kind: 'draw', phase: 'cancel' });
  }, [onLiveEdit]);
}

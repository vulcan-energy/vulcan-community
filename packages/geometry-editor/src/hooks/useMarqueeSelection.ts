// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { useState, useRef, useCallback, useEffect } from 'react';
import { segmentIntersectsRect, worldToCanvas, canvasToWorld } from '../lib/shapeUtils';
import type Konva from 'konva';
import type { Element, ElementType } from '../geometry/types';
import type { Selection } from '../stores/geometryStore/slices/selectionSlice';
import { clearVertexLengthPillPreview } from '../components/canvas/elementDragPreview';
import {
  beginCanvasInteraction,
  cancelCanvasInteraction,
  endCanvasInteraction,
  type CanvasInteractionSession,
} from '../components/canvas/canvasInteractionSession';
import {
  cancelVertexCanvasInteraction,
  endVertexCanvasInteraction,
  finalizeVertexDragFromState,
  getVertexDragState,
  setVertexDragState,
} from '../components/canvas/vertexDragSession';
import type { DrawMode, DrawnRectangleRoomState } from './useDrawingMode';
import { MIN_RECTANGLE_ROOM_SIDE_M } from '../lib/rectangleRoomSize';
import { isElementOnActiveCanvasFloor, type CanvasFloorListEntry } from '../lib/elementCanvasFloor';
import { selectionForElement } from '../lib/drawnElementSelection';
import {
  createMarqueeSelectionSignal,
  type MarqueeSelectionPreview,
} from '../components/canvas/marqueeSelectionSignal';

export type MarqueeState = MarqueeSelectionPreview;

export interface UseMarqueeSelectionDeps {
  scale: number;
  panOffset: { x: number; y: number };
  canvasCenter: { x: number; y: number };
  elementsById: Record<string, Element>;
  elementIds: string[];
  drawMode: string;
  setSelection: (sel: Selection) => void;
  setSelectedElementIds: (ids: string[]) => void;
  updateElement: (id: string, updates: Partial<Element>, skipAutoSave?: boolean) => void;
  currentFloorZ: number;
  floors?: CanvasFloorListEntry[];
  overlayMoveMode?: boolean;
  overlayCalibrateMode?: boolean;
  orthogonalRoomStart: { x: number; y: number } | null;
  orthogonalRoomEnd: { x: number; y: number } | null;
  setOrthogonalRoomStart: (v: { x: number; y: number } | null) => void;
  setOrthogonalRoomEnd: (v: { x: number; y: number } | null) => void;
  setDrawnRectangleRoom: (v: DrawnRectangleRoomState) => void;
  finalizeRoom: (roomElementIds: string[]) => void;
  createPlaceholderZone: () => string;
  createPlaceholderElement: (zoneId: string, elementType: ElementType, name?: string) => string;
  drawElementType: ElementType;
  setDrawMode: (mode: DrawMode) => void;
  setCurrentFloorZ: (z: number) => void;
  zones: Array<{ id: string }>;
  commitVertexPositionUpdates?: (updates: Array<{ elementId: string; vertexIndex: number; newPosition: { x: number; y: number; z: number } }>, skipAutoSave?: boolean) => void;
  /** An empty marquee (a click on empty canvas) asks this first; true when it set the selection itself. */
  leaveToOrigin?: () => boolean;
  /** Where a rectangle room's corner goes: the snapped point the pointer shows (`resolveDrawSnap`). */
  snapRoomCorner: (world: { x: number; y: number }) => { x: number; y: number };
}

/**
 * Whether Konva sends a click for this release: when it ends on empty stage, or on the node the
 * press began on. Only then may the release skip "the next click", else it swallows the user's.
 * (Konva sends none after a node drag either; neither caller arms after one: a drag stops the
 * marquee and room moves.)
 */
export function releaseSendsClick(e: { target: { getStage?: () => unknown } }, pressTarget: unknown): boolean {
  return e.target === e.target.getStage?.() || e.target === pressTarget;
}

export function roomFloorElementTypeForCanvasFloor(
  floorZ: number,
): 'BuildingElementGround' | 'BuildingElementAdjacentConditionedSpace' {
  return floorZ >= 1 ? 'BuildingElementAdjacentConditionedSpace' : 'BuildingElementGround';
}

export function useMarqueeSelection(deps: UseMarqueeSelectionDeps) {
  const {
    scale,
    panOffset,
    canvasCenter,
    elementsById,
    drawMode,
    setSelection,
    setSelectedElementIds,
    updateElement,
    currentFloorZ,
    floors,
    overlayMoveMode = false,
    overlayCalibrateMode = false,
    orthogonalRoomStart,
    orthogonalRoomEnd,
    setOrthogonalRoomStart,
    setOrthogonalRoomEnd,
    setDrawnRectangleRoom,
    finalizeRoom,
    createPlaceholderZone,
    createPlaceholderElement,
    drawElementType,
    setDrawMode,
    setCurrentFloorZ,
    zones,
    commitVertexPositionUpdates,
    leaveToOrigin,
    snapRoomCorner,
  } = deps;

  const [marqueeSelection, setMarqueeSelectionState] = useState<MarqueeState | null>(null);
  const marqueeSelectionRef = useRef<MarqueeState | null>(null);
  const [marqueePreviewSignal] = useState(createMarqueeSelectionSignal);
  const marqueeJustCompletedRef = useRef<boolean>(false);
  /** The node a draw or marquee press began on: Konva sends the release's click only if it ends there or on empty stage. */
  const pressTargetRef = useRef<unknown>(null);
  const marqueeInteractionRef = useRef<CanvasInteractionSession | null>(null);
  const setMarqueeSelection = useCallback((next: MarqueeState | null) => {
    const activeNext = next?.isActive ? next : null;
    marqueeSelectionRef.current = activeNext;
    setMarqueeSelectionState(activeNext);
    marqueePreviewSignal.set(activeNext);
  }, [marqueePreviewSignal]);
  const completeMarqueeInteraction = useCallback((commit: boolean) => {
    const session = marqueeInteractionRef.current;
    marqueeInteractionRef.current = null;
    if (!session) return;
    if (commit) {
      endCanvasInteraction(session, { committed: true });
    } else {
      cancelCanvasInteraction(session);
    }
  }, []);
  // A button released off the canvas (over a panel) never reaches the stage: the box would stay until Esc.
  // The stage's own release runs first and ends the box; this one only catches a release that missed it.
  const marqueeIsActive = marqueeSelection !== null;
  useEffect(() => {
    if (!marqueeIsActive) return undefined;
    const release = () => {
      if (!marqueeSelectionRef.current) return;
      setMarqueeSelection(null);
      completeMarqueeInteraction(false);
    };
    window.addEventListener('mouseup', release);
    return () => window.removeEventListener('mouseup', release);
  }, [marqueeIsActive, setMarqueeSelection, completeMarqueeInteraction]);
  useEffect(() => () => {
    completeMarqueeInteraction(false);
  }, [completeMarqueeInteraction]);

  const handleMarqueeStart = useCallback(
    (e: Konva.KonvaEventObject<MouseEvent>) => {
      if (overlayMoveMode || overlayCalibrateMode) return;
      pressTargetRef.current = e.target;

      if (drawMode === 'orthogonal-room') {
        const stage = e.target.getStage()!;
        const pointer = stage.getPointerPosition();
        if (!pointer) return;
        const corner = snapRoomCorner(canvasToWorld(pointer, scale, panOffset, canvasCenter));
        setOrthogonalRoomStart(corner);
        setOrthogonalRoomEnd(corner);
        return;
      }

      if (drawMode !== 'none') return;
      if (e.target !== e.target.getStage()) return;

      const stage = e.target.getStage()!;
      const pointer = stage.getPointerPosition();
      if (!pointer) return;
      const session = beginCanvasInteraction({
        kind: 'marquee',
        targetId: 'stage',
        preview: {
          mode: 'signalOnly',
          reset: () => {
            setMarqueeSelection(null);
          },
        },
      });
      if (!session) return;
      marqueeInteractionRef.current = session;

      setMarqueeSelection({
        isActive: true,
        startX: pointer.x,
        startY: pointer.y,
        endX: pointer.x,
        endY: pointer.y,
      });
    },
    [drawMode, scale, panOffset, canvasCenter, overlayMoveMode, overlayCalibrateMode, setOrthogonalRoomStart, setOrthogonalRoomEnd, setMarqueeSelection, snapRoomCorner]
  );

  const handleMarqueeMove = useCallback(
    (e: Konva.KonvaEventObject<MouseEvent>) => {
      if (drawMode === 'orthogonal-room' && orthogonalRoomStart) {
        const stage = e.target.getStage()!;
        const pointer = stage.getPointerPosition();
        if (!pointer) return;
        setOrthogonalRoomEnd(snapRoomCorner(canvasToWorld(pointer, scale, panOffset, canvasCenter)));
        return;
      }

      const activeMarquee = marqueeSelectionRef.current;
      if (!activeMarquee?.isActive) return;

      const stage = e.target.getStage()!;
      const pointer = stage.getPointerPosition();
      if (!pointer) {
        completeMarqueeInteraction(false);
        return;
      }

      const next = {
        ...activeMarquee,
        endX: pointer.x,
        endY: pointer.y,
      };
      marqueeSelectionRef.current = next;
      marqueePreviewSignal.set(next);
    },
    [drawMode, orthogonalRoomStart, scale, panOffset, canvasCenter, setOrthogonalRoomEnd, marqueePreviewSignal, completeMarqueeInteraction, snapRoomCorner]
  );

  const handleMarqueeEnd = useCallback(
    (e: Konva.KonvaEventObject<MouseEvent>) => {
      const vertexDragState = getVertexDragState();
      const vertexDragTarget = vertexDragState?.draggedNode;

      if (vertexDragState && commitVertexPositionUpdates) {
        finalizeVertexDragFromState(commitVertexPositionUpdates, () => clearVertexLengthPillPreview(vertexDragTarget));
        endVertexCanvasInteraction(vertexDragTarget, { committed: true });
      } else if (vertexDragState) {
        console.warn(
          '[VertexSnapMode] Fallback triggered but commitVertexPositionUpdates not available'
        );
        clearVertexLengthPillPreview(vertexDragTarget);
        setVertexDragState(null);
        cancelVertexCanvasInteraction(vertexDragTarget);
      }

      if (drawMode === 'orthogonal-room' && orthogonalRoomStart && orthogonalRoomEnd) {
        const start = orthogonalRoomStart;
        const end = orthogonalRoomEnd;
        const minX = Math.min(start.x, end.x);
        const maxX = Math.max(start.x, end.x);
        const minY = Math.min(start.y, end.y);
        const maxY = Math.max(start.y, end.y);
        const width = maxX - minX;
        const height = maxY - minY;

        if (width >= MIN_RECTANGLE_ROOM_SIDE_M && height >= MIN_RECTANGLE_ROOM_SIDE_M) {
          const elementZ = currentFloorZ;
          const targetZoneId = zones.length > 0 ? zones[0].id : createPlaceholderZone();

          const wallIds: string[] = [];
          const wallCoords = [
            [
              { x: minX, y: minY, z: elementZ },
              { x: maxX, y: minY, z: elementZ },
            ],
            [
              { x: maxX, y: minY, z: elementZ },
              { x: maxX, y: maxY, z: elementZ },
            ],
            [
              { x: maxX, y: maxY, z: elementZ },
              { x: minX, y: maxY, z: elementZ },
            ],
            [
              { x: minX, y: maxY, z: elementZ },
              { x: minX, y: minY, z: elementZ },
            ],
          ];

          wallCoords.forEach((coords) => {
            const wallId = createPlaceholderElement(targetZoneId, drawElementType);
            updateElement(wallId, { coordinates: coords });
            wallIds.push(wallId);
          });

          const floorElementType = roomFloorElementTypeForCanvasFloor(elementZ);
          const floorId = createPlaceholderElement(targetZoneId, floorElementType);
          const floorCoords = [
            { x: minX, y: minY, z: elementZ },
            { x: maxX, y: minY, z: elementZ },
            { x: maxX, y: maxY, z: elementZ },
            { x: minX, y: maxY, z: elementZ },
          ];
          updateElement(floorId, {
            coordinates: floorCoords,
            ...(floorElementType === 'BuildingElementAdjacentConditionedSpace' ? { pitch: 180 } : {}),
          });

          setCurrentFloorZ(elementZ);

          // The room is kept as drawn and selected. Its width and length show on two sides, the
          // width ready to type (Tab goes to the length).
          const roomElementIds = [...wallIds, floorId];
          finalizeRoom(roomElementIds);
          setSelectedElementIds(roomElementIds);
          setSelection(null);
          setDrawnRectangleRoom({
            roomElementIds,
            editor: { side: 'width', value: width.toFixed(2), typed: false, error: false },
          });
          // The click that ends this drag must not clear the new selection.
          marqueeJustCompletedRef.current = releaseSendsClick(e, pressTargetRef.current);

          setOrthogonalRoomStart(null);
          setOrthogonalRoomEnd(null);
          setDrawMode('none');
        } else {
          setOrthogonalRoomStart(null);
          setOrthogonalRoomEnd(null);
          setDrawMode('none');
        }
        return;
      }

      const activeMarquee = marqueeSelectionRef.current;
      if (!activeMarquee?.isActive) return;

      const stage = e.target.getStage()!;
      const pointer = stage.getPointerPosition();
      if (!pointer) return;

      const minX = Math.min(activeMarquee.startX, pointer.x);
      const maxX = Math.max(activeMarquee.startX, pointer.x);
      const minY = Math.min(activeMarquee.startY, pointer.y);
      const maxY = Math.max(activeMarquee.startY, pointer.y);

      const elementsInMarquee = Object.values(elementsById).filter((element) => {
        if (!element.coordinates || !isElementOnActiveCanvasFloor(element, currentFloorZ, floors)) return false;

        const canvasCoords = element.coordinates.map((coord) =>
          worldToCanvas(coord, scale, panOffset, canvasCenter)
        );

        const hasVertexInside = canvasCoords.some(
          (coord) => coord.x >= minX && coord.x <= maxX && coord.y >= minY && coord.y <= maxY
        );
        if (hasVertexInside) return true;

        for (let i = 0; i < canvasCoords.length; i++) {
          const p1 = canvasCoords[i];
          const p2 = canvasCoords[(i + 1) % canvasCoords.length];
          if (segmentIntersectsRect(p1, p2, { minX, maxX, minY, maxY })) {
            return true;
          }
        }
        return false;
      });

      const elementIds = elementsInMarquee.map((el) => el.id);
      marqueeJustCompletedRef.current = releaseSendsClick(e, pressTargetRef.current);
      if (elementIds.length === 0 && leaveToOrigin?.()) {
        // Left "Edit all N windows" for the window it was opened from.
      } else {
        setSelectedElementIds(elementIds);
        if (elementIds.length === 1) {
          const selectedElement = elementsInMarquee[0];
          setSelection(selectionForElement(selectedElement));
        } else {
          setSelection(null);
        }
      }

      setMarqueeSelection(null);
      completeMarqueeInteraction(true);
    },
    [
      drawMode,
      orthogonalRoomStart,
      orthogonalRoomEnd,
      scale,
      panOffset,
      canvasCenter,
      currentFloorZ,
      floors,
      zones,
      createPlaceholderZone,
      drawElementType,
      updateElement,
      setDrawMode,
      setOrthogonalRoomStart,
      setOrthogonalRoomEnd,
      setDrawnRectangleRoom,
      finalizeRoom,
      createPlaceholderElement,
      setCurrentFloorZ,
      setSelectedElementIds,
      setSelection,
      elementsById,
      commitVertexPositionUpdates,
      completeMarqueeInteraction,
      setMarqueeSelection,
      leaveToOrigin,
    ]
  );

  return {
    marqueeSelection,
    setMarqueeSelection,
    marqueePreviewSignal,
    marqueeJustCompletedRef,
    handleMarqueeStart,
    handleMarqueeMove,
    handleMarqueeEnd,
  };
}

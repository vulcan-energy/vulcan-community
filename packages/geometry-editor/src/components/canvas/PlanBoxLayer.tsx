// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { useRef, useState } from 'react';
import { Layer, Rect } from 'react-konva';
import type { KonvaEventObject } from 'konva/lib/Node';
import type { Stage } from 'konva/lib/Stage';
import type { GuideOverlay } from '../../geometry/guideOverlay';
import type { PlanBox } from '../../lib/planReader/drawPlan';
import { canvasToWorld, worldToCanvas } from '../../lib/shapeUtils';
import { dismissUndoToast } from '../../lib/undoToast';

type Point = { x: number; y: number };

type PlanBoxLayerProps = {
  overlay: GuideOverlay;
  pxPerM: number;
  /** The plan picture's size, in its pixels. */
  size: { width: number; height: number };
  /** The box stays on show, and no other starts. */
  reading: boolean;
  view: { scale: number; panOffset: Point; canvasCenter: Point };
  /** Where the pointer is on the canvas as it is shown. */
  pointerOf: (stage: Stage | null) => Point | null;
  onBox: (box: PlanBox) => void;
};

/** Over the plan while the assessor drags a box round one floor of it. A press outside the plan does nothing. */
export function PlanBoxLayer({ overlay, pxPerM, size, reading, view: { scale, panOffset, canvasCenter }, pointerOf, onBox }: PlanBoxLayerProps) {
  const [box, setBox] = useState<{ start: Point; end: Point } | null>(null);
  const dragging = useRef(false);
  const { pos_m } = overlay;
  /** The pointer on the plan's picture, kept inside it. */
  const pointerOnPlan = (event: KonvaEventObject<PointerEvent>): Point | null => {
    const pointer = pointerOf(event.target.getStage());
    if (!pointer) return null;
    const world = canvasToWorld(pointer, scale, panOffset, canvasCenter);
    return {
      x: Math.max(0, Math.min(size.width, (world.x - pos_m.x) * pxPerM)),
      y: Math.max(0, Math.min(size.height, (pos_m.y - world.y) * pxPerM)),
    };
  };
  const onCanvas = (a: Point, b: Point) => {
    const [from, to] = [a, b].map((point) => worldToCanvas({ x: pos_m.x + point.x / pxPerM, y: pos_m.y - point.y / pxPerM }, scale, panOffset, canvasCenter));
    return { x: Math.min(from.x, to.x), y: Math.min(from.y, to.y), width: Math.abs(to.x - from.x), height: Math.abs(to.y - from.y) };
  };
  return (
    <Layer>
      <Rect
        {...onCanvas({ x: 0, y: 0 }, { x: size.width, y: size.height })}
        fill="rgba(0,0,0,0)"
        stroke="rgba(234,253,90,0.35)"
        strokeWidth={1}
        dash={[6, 4]}
        // The canvas starts no selection box; its middle-button pan stays.
        onMouseDown={(event) => { if (event.evt.button === 0) event.cancelBubble = true; }}
        onClick={(event) => { event.cancelBubble = true; }}
        onPointerDown={(event) => {
          if (reading || event.evt.button !== 0) return;
          const start = pointerOnPlan(event);
          if (!start) return;
          event.target.setPointerCapture(event.pointerId);
          dragging.current = true;
          dismissUndoToast(); // it was about the box before
          setBox({ start, end: start });
        }}
        onPointerMove={(event) => {
          const end = dragging.current && pointerOnPlan(event);
          if (end) setBox((now) => now && { ...now, end });
        }}
        onPointerCancel={() => { dragging.current = false; setBox(null); }}
        onPointerUp={(event) => {
          const end = dragging.current && pointerOnPlan(event);
          dragging.current = false;
          if (!end || !box) return;
          setBox({ start: box.start, end });
          onBox({ x: Math.min(box.start.x, end.x), y: Math.min(box.start.y, end.y), width: Math.abs(end.x - box.start.x), height: Math.abs(end.y - box.start.y) });
        }}
      />
      {box && (
        <Rect {...onCanvas(box.start, box.end)} fill="rgba(234,253,90,0.12)" stroke="#FFD93D" strokeWidth={2} listening={false} />
      )}
    </Layer>
  );
}

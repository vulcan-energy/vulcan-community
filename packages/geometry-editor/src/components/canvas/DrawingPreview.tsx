// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import React, { memo, useEffect, useRef, useState } from 'react';
import type Konva from 'konva';
import { Group, Line, Circle, Rect, Text } from 'react-konva';
import {
  getDrawModeTooltipPillWidth,
  DRAW_MODE_TOOLTIP_PILL_HEIGHT,
  DRAW_MODE_TOOLTIP_PILL_FONT_FAMILY,
  DRAW_MODE_TOOLTIP_PILL_PADDING,
} from '../../lib/drawModeTooltipPill';
import {
  classifyHoverHandle,
  getDrawModeTooltipText,
  getHoverHintText,
  ADD_POINT_HINT,
  type HoverHintTarget,
} from '../../lib/drawModeTooltipPill';
import { worldToCanvas } from '../../lib/shapeUtils';
import { calculateDrawingPreviewArrow, calculateArrowPoints } from '../../lib/directionArrows';
import { buildPvPanelRectangleCoords } from '../../lib/pvPanelFootprint';
import { clearOfPanels, type VisibleCanvas } from '../../lib/canvasPanels';
import type { RectBounds } from '../../lib/labelUtils';
import type { DrawMode } from '../../hooks/useDrawingMode';
import type { BuildingElementOpaque, ElementType } from '../../geometry/types';
import { arcFacetCorners, bayPlanCorners, bayShapeParameters, onHost, type BayDraft } from '../../lib/hemieBundles';
import type { DrawingCanvasPalette } from './drawingPreviewPalette';
import type { DrawSnapFeedback } from '../../lib/drawSnapFeedback';

// Blue dot + hint pill track snap/cursor while drawing; fall back to a committed
// vertex only when the pointer is unavailable (e.g. cursor left the stage).
function getPlacementStartPoint(
  drawMode: DrawMode,
  drawPoints: Array<{ x: number; y: number }>,
  _roomWalls: Array<{ x: number; y: number }>,
  orthogonalRoomStart: { x: number; y: number } | null,
  drawCursor: { x: number; y: number } | null,
  drawSnapTargetRef: React.RefObject<{ x: number; y: number } | null>
): { x: number; y: number } | null {
  if (drawMode === 'none') return null;

  const snapOrCursor = drawSnapTargetRef.current || drawCursor || null;

  if (drawMode === 'point' || drawMode === 'room' || drawMode === 'dormer' || drawMode === 'bay' || drawMode === 'conservatory' || drawMode === 'split-wall') {
    return snapOrCursor;
  }

  if (drawMode === 'line' || drawMode === 'door' || drawMode === 'tb-plan-line' || drawMode === 'tb-vertical-line' || drawMode === 'tb-slope-line') {
    if (snapOrCursor) return snapOrCursor;
    if (drawPoints.length === 1) return drawPoints[0];
    return null;
  }

  if (drawMode === 'polygon' || drawMode === 'space-label-polygon' || drawMode === 'sloped-polygon') {
    if (snapOrCursor) return snapOrCursor;
    if (drawPoints.length > 0) return drawPoints[drawPoints.length - 1];
    return null;
  }

  if (drawMode === 'orthogonal-room') {
    if (snapOrCursor) return snapOrCursor;
    if (orthogonalRoomStart) return orthogonalRoomStart;
    return null;
  }

  return null;
}

// Render drawing tooltip with the same high-contrast surface as canvas labels.
function renderDrawingTooltip(
  text: string,
  at: { x: number; y: number },
  palette: DrawingCanvasPalette,
  // The "inside" mark shows beside the pointer's message: each needs its own key.
  key = 'drawing-tooltip',
  /** The panels over the canvas (`readCanvasPanels`): a message that would run under one goes left of the pointer, else beside the panel. */
  panels: readonly RectBounds[] = [],
  /** The canvas the message stays inside, below the page header (`getGeometryCanvasOverlaySafeTopPx`). */
  visible: VisibleCanvas | null = null,
) {
  // A long message wraps at a readable width instead of running off the canvas.
  const MAX_TOOLTIP_WIDTH = 320;
  const oneLine = Math.max(60, text.length * 8 + 16);
  const tooltipWidth = Math.min(oneLine, MAX_TOOLTIP_WIDTH);
  const lines = Math.ceil(oneLine / tooltipWidth);
  const tooltipHeight = 12 + lines * 15;
  // The callers place it 10 px right of the pointer: left of it, the same gap.
  const position = clearOfPanels({ ...at, width: tooltipWidth, height: tooltipHeight }, panels, visible, [{ x: at.x - 20 - tooltipWidth, y: at.y }]);

  return (
    <Group key={key}>
      <Rect
        x={position.x}
        y={position.y}
        width={tooltipWidth}
        height={tooltipHeight}
        fill={palette.tooltipBg}
        stroke={palette.tooltipBorder}
        strokeWidth={1}
        cornerRadius={8}
        shadowColor={palette.tooltipShadow}
        shadowBlur={4}
        shadowOffset={{ x: 0, y: 2 }}
        listening={false}
      />
      <Text
        x={position.x + 8}
        y={position.y + 6}
        text={text}
        fontSize={12}
        fill={palette.tooltipText}
        fontStyle="bold"
        width={tooltipWidth - 16}
        lineHeight={1.25}
        wrap="word"
        listening={false}
      />
    </Group>
  );
}

/** The ring round the corner or point a drag or a draw click snaps to. */
export function renderSnapRing(name: string, at: { x: number; y: number }, stroke: string) {
  return <Circle name={name} x={at.x} y={at.y} radius={9} stroke={stroke} strokeWidth={3} listening={false} />;
}

export function renderDrawModeTooltipPill(
  text: string,
  position: { x: number; y: number },
  palette: DrawingCanvasPalette,
  key = 'draw-mode-tooltip-pill',
) {
  const width = getDrawModeTooltipPillWidth(text);
  const innerW = width - DRAW_MODE_TOOLTIP_PILL_PADDING * 2;

  return (
    <Group key={key}>
      <Rect
        x={position.x}
        y={position.y}
        width={width}
        height={DRAW_MODE_TOOLTIP_PILL_HEIGHT}
        fill={palette.snap}
        cornerRadius={10}
        listening={false}
      />
      <Text
        x={position.x + DRAW_MODE_TOOLTIP_PILL_PADDING}
        y={position.y + 4}
        text={text}
        fontSize={11}
        fill={palette.snapText}
        fontStyle="normal"
        fontFamily={DRAW_MODE_TOOLTIP_PILL_FONT_FAMILY}
        width={innerW}
        align="center"
        listening={false}
      />
    </Group>
  );
}

export interface DrawingPreviewProps extends Partial<DrawSnapFeedback> {
  drawMode: DrawMode;
  drawPoints: Array<{ x: number; y: number }>;
  drawCursor: { x: number; y: number } | null;
  drawAngleSnapped: boolean;
  drawSnapTargetRef: React.RefObject<{ x: number; y: number } | null>;
  roomWalls: Array<{ x: number; y: number }>;
  orthogonalRoomStart: { x: number; y: number } | null;
  orthogonalRoomEnd: { x: number; y: number } | null;
  scale: number;
  panOffset: { x: number; y: number };
  canvasCenter: { x: number; y: number };
  drawElementType: ElementType;
  multiDrawModifierHeld: boolean;
  /** Preset/module long×short (m) for PV ghost footprint while drawing */
  pvFootprintPreview: { longM: number; shortM: number; pitchDegrees?: number } | null;
  /** Resolved plan cutout (mono-pitch defaults) while hovering a valid sloped host in dormer draw mode */
  dormerDrawPreviewCutout: Array<{ x: number; y: number; z: number }> | null;
  /** Bay or conservatory placement: the wall its opening is on. The opening, then the footprint, is drawn with its length. */
  bundleDrawHost?: BuildingElementOpaque | null;
  /** Bay or conservatory placement, before the first click: the wall under the cursor that can take the part. */
  bundleHostAt?: (point: { x: number; y: number }) => BuildingElementOpaque | null;
  /** Roof placement: the outline a click at the cursor fits, and the hint beside the cursor (`roofToolHover`). */
  roofHoverAt?: (point: { x: number; y: number }) => { ring: Array<{ x: number; y: number }>; badge: string | null } | null;
  /** Conservatory placement: an arc's end clicked (its curve follows the cursor) and the facets, or the footprint closed. */
  conservatoryDraft?: { arc: boolean; arcEnd: { x: number; y: number } | null; facets: number } | null;
  /** Bay placement: its shape (box, canted or bow) and a bow's facets. */
  bayDraft?: BayDraft | null;
  drawingTooltip: { visible: boolean; text: string; position: { x: number; y: number }; avoid?: RectBounds };
  /** The shown panels over the canvas (canvas px, `readCanvasPanels`), which the pointer's message stays clear of. */
  panels?: readonly RectBounds[];
  /** The canvas below the page header, which the pointer's message stays inside. */
  visibleCanvas?: VisibleCanvas | null;
  segmentLengthPreview: { visible: boolean; text: string; position: { x: number; y: number } };
  /** Bends of a Shift route preview (an L or a dog-leg); the preview line runs through them. */
  drawBends?: Array<{ x: number; y: number }>;
  canvasPalette: DrawingCanvasPalette;
}

const NO_BENDS: Array<{ x: number; y: number }> = [];
const NO_PANELS: readonly RectBounds[] = [];

export const DrawingPreview = memo<DrawingPreviewProps>(function DrawingPreview({
  drawMode,
  drawPoints,
  drawCursor,
  drawAngleSnapped,
  drawSnapTargetRef,
  roomWalls,
  orthogonalRoomStart,
  orthogonalRoomEnd,
  scale,
  panOffset,
  canvasCenter,
  drawElementType,
  multiDrawModifierHeld,
  pvFootprintPreview,
  dormerDrawPreviewCutout,
  bundleDrawHost = null,
  bundleHostAt,
  roofHoverAt,
  conservatoryDraft = null,
  bayDraft = null,
  drawingTooltip,
  panels = NO_PANELS,
  visibleCanvas = null,
  segmentLengthPreview,
  drawBends = NO_BENDS,
  drawSnapHint = '',
  drawSnapRing = false,
  drawSnapLines = NO_BENDS,
  canvasPalette,
}) {
  const w2c = (p: { x: number; y: number }) => worldToCanvas(p, scale, panOffset, canvasCenter);
  const isPvSlopedDraw = drawMode === 'sloped-polygon' && drawElementType === 'OnSiteGeneration';
  const palette = canvasPalette;

  return (
    <Group>
      {/* Line draw mode: preview from first point to cursor */}
      {(drawMode === 'line' || drawMode === 'door' || drawMode === 'tb-plan-line' || drawMode === 'tb-slope-line') && drawPoints.length === 1 && drawCursor && (
        <>
          <Line
            points={[drawPoints[0], ...drawBends, drawCursor].flatMap((p) => [w2c(p).x, w2c(p).y])}
            stroke={drawAngleSnapped ? palette.snap : palette.guide}
            strokeWidth={2}
            dash={[4, 4]}
            listening={false}
          />
          {drawElementType !== 'BuildingElementOpaque' && drawElementType !== 'BuildingElementTransparent' ? null : (() => {
            const previewArrow = calculateDrawingPreviewArrow(
              drawPoints[0],
              drawCursor,
              0,
              scale
            );
            if (!previewArrow) return null;
            const dx = drawCursor.x - drawPoints[0].x;
            const dy = drawCursor.y - drawPoints[0].y;
            const wallDirection = (Math.atan2(dy, dx) * 180) / Math.PI;
            const normalDirection = wallDirection + 90;
            const orientation360 = (90 + normalDirection + 360) % 360;
            const arrow = calculateDrawingPreviewArrow(
              drawPoints[0],
              drawCursor,
              orientation360,
              scale
            );
            if (!arrow) return null;
            const centerCanvas = w2c({ x: arrow.centerX, y: arrow.centerY });
            const arrowCanvas = w2c({ x: arrow.arrowX, y: arrow.arrowY });
            const arrowPoints = calculateArrowPoints({
              centerX: centerCanvas.x,
              centerY: centerCanvas.y,
              arrowX: arrowCanvas.x,
              arrowY: arrowCanvas.y,
              orientation: arrow.orientation,
            });
            return (
              <>
                <Line
                  points={[centerCanvas.x, centerCanvas.y, arrowCanvas.x, arrowCanvas.y]}
                  stroke={palette.guide}
                  strokeWidth={2}
                  lineCap="round"
                  listening={false}
                />
                <Line
                  points={[
                    arrowPoints.tip.x, arrowPoints.tip.y,
                    arrowPoints.left.x, arrowPoints.left.y,
                    arrowPoints.tip.x, arrowPoints.tip.y,
                    arrowPoints.right.x, arrowPoints.right.y,
                  ]}
                  stroke={palette.guide}
                  strokeWidth={2}
                  lineCap="round"
                  lineJoin="round"
                  listening={false}
                />
              </>
            );
          })()}
        </>
      )}

      {/* Unified blue dot and tooltip pill for all draw modes */}
      {(() => {
        const placementPoint = getPlacementStartPoint(
          drawMode,
          drawPoints,
          roomWalls,
          orthogonalRoomStart,
          drawCursor,
          drawSnapTargetRef
        );
        if (!placementPoint) return null;
        const baseTooltipText = getDrawModeTooltipText(
          drawMode,
          drawPoints,
          roomWalls,
          orthogonalRoomStart,
          orthogonalRoomEnd,
          drawCursor,
          drawSnapTargetRef,
          drawElementType,
          multiDrawModifierHeld,
          drawBends.length > 0,
          conservatoryDraft,
          bayDraft,
        );
        const tooltipText = baseTooltipText && drawPoints.length === 0 && (drawElementType === 'ThermalBridgeLinear' || drawElementType === 'MechanicalVentilationDuctwork' || drawElementType === 'WaterPipework')
          ? `${baseTooltipText} · Hold A for suggestions`
          : baseTooltipText;
        const pillText = tooltipText && [tooltipText, drawSnapHint].filter(Boolean).join(' · ');
        const canvasPos = w2c(placementPoint);
        const tooltipWidth = pillText ? getDrawModeTooltipPillWidth(pillText) : 0;
        return (
          <Group key="draw-mode-indicator">
            {drawSnapLines.flatMap((p, i) => (i % 2 ? [] : [
              <Line
                key={[p, drawSnapLines[i + 1]].flatMap((q) => [q.x, q.y]).join()}
                name="draw-snap-line"
                points={[p, drawSnapLines[i + 1]].flatMap((q) => [w2c(q).x, w2c(q).y])}
                stroke={palette.snap}
                // A plan's own lines are thin, and close together at a wall.
                strokeWidth={drawSnapLines.length > 2 ? 2 : 4}
                lineCap="round"
                listening={false}
              />,
            ]))}
            {drawSnapRing && renderSnapRing('draw-snap-ring', canvasPos, palette.snap)}
            <Circle
              name="drawing-preview-cursor"
              x={canvasPos.x}
              y={canvasPos.y}
              radius={3}
              fill={palette.snap}
              listening={false}
            />
            {pillText && (() => {
              // Keep the pill inside the canvas (canvasCenter is half the stage size).
              const x = Math.max(4, Math.min(canvasPos.x - tooltipWidth / 2, canvasCenter.x * 2 - tooltipWidth - 4));
              let y = Math.max(4, Math.min(
                // A bay's or conservatory's projection step: past the cursor and its length label, away from the wall.
                (drawMode === 'bay' || drawMode === 'conservatory') && drawPoints.length > 1 && canvasPos.y > w2c(drawPoints[1]).y
                  ? canvasPos.y + 36
                  : canvasPos.y - 15 - DRAW_MODE_TOOLTIP_PILL_HEIGHT,
                canvasCenter.y * 2 - DRAW_MODE_TOOLTIP_PILL_HEIGHT - 4,
              ));
              // The segment's length pill can sit where the hint does (a short door): the hint goes above it.
              if (segmentLengthPreview.visible) {
                const lengthWidth = getDrawModeTooltipPillWidth(segmentLengthPreview.text);
                const lengthX = segmentLengthPreview.position.x - lengthWidth / 2;
                const lengthY = segmentLengthPreview.position.y - DRAW_MODE_TOOLTIP_PILL_HEIGHT / 2;
                const overlaps = x < lengthX + lengthWidth && lengthX < x + tooltipWidth
                  && y < lengthY + DRAW_MODE_TOOLTIP_PILL_HEIGHT && lengthY < y + DRAW_MODE_TOOLTIP_PILL_HEIGHT;
                if (overlaps) y = Math.max(4, lengthY - DRAW_MODE_TOOLTIP_PILL_HEIGHT - 4);
              }
              return renderDrawModeTooltipPill(pillText, { x, y }, palette);
            })()}
          </Group>
        );
      })()}

      {/* Roof placement: the outline a click fits, and the flat roof it fits around or replaces. */}
      {drawMode === 'roof' && drawCursor && (() => {
        const hover = roofHoverAt?.(drawCursor);
        if (!hover) return null;
        const at = w2c(drawCursor);
        return (
          <>
            <Line
              points={hover.ring.flatMap((p) => [w2c(p).x, w2c(p).y])}
              stroke={palette.guide}
              strokeWidth={2}
              dash={[6, 4]}
              closed
              fill={palette.guideFill}
              listening={false}
            />
            {hover.badge && renderDrawModeTooltipPill(hover.badge, { x: at.x + 14, y: at.y + 14 }, palette)}
          </>
        );
      })()}

      {/* Bay or conservatory placement: "inside" on the dwelling side of the wall, so the part goes the other way. */}
      {(drawMode === 'bay' || drawMode === 'conservatory') && (() => {
        const host = bundleDrawHost ?? (drawCursor && drawPoints.length === 0 ? bundleHostAt?.(drawCursor) : null);
        // A conservatory goes only on a ground-floor wall.
        if (!host || (drawMode === 'conservatory' && Math.floor(host.coordinates[0].z) !== 0)) return null;
        const [A, B] = host.coordinates;
        const length = Math.hypot(B.x - A.x, B.y - A.y) || 1;
        // Near the end away from the cursor, 52 px in from the wall: clear of the hint above the cursor at any zoom.
        const cursorT = drawCursor ? ((drawCursor.x - A.x) * (B.x - A.x) + (drawCursor.y - A.y) * (B.y - A.y)) / (length * length) : 0;
        const t = cursorT < 0.5 ? 0.7 : 0.3;
        const onWall = { x: A.x + (B.x - A.x) * t, y: A.y + (B.y - A.y) * t };
        const base = w2c(onWall);
        const inward = w2c({ x: onWall.x - (B.y - A.y) / length, y: onWall.y + (B.x - A.x) / length });
        const unit = Math.hypot(inward.x - base.x, inward.y - base.y) || 1;
        const at = { x: base.x + ((inward.x - base.x) / unit) * 52, y: base.y + ((inward.y - base.y) / unit) * 52 };
        return renderDrawingTooltip('inside', { x: at.x - 30, y: at.y - 12 }, palette, 'inside-mark', [], visibleCanvas);
      })()}

      {/* A conservatory's footprint: its corners so far, an arc through the cursor, then the cursor; dashed back to the wall. */}
      {drawMode === 'conservatory' && bundleDrawHost && drawPoints.length > 0 && (() => {
        const last = drawPoints[drawPoints.length - 1];
        const arcEnd = conservatoryDraft?.arcEnd ?? null;
        const tail = !drawCursor ? [] : arcEnd
          ? [...arcFacetCorners(last, arcEnd, drawCursor, conservatoryDraft?.facets ?? 5), arcEnd]
          : [drawCursor];
        const points = [...drawPoints, ...tail];
        const end = points[points.length - 1];
        const closing = points.length >= 3 ? [end, onHost(bundleDrawHost, end).point] : [];
        return (
          <>
            <Line
              points={points.flatMap((p) => [w2c(p).x, w2c(p).y])}
              stroke={palette.guide}
              strokeWidth={2}
              listening={false}
            />
            {closing.length > 0 && (
              <Line
                points={closing.flatMap((p) => [w2c(p).x, w2c(p).y])}
                stroke={palette.guide}
                strokeWidth={2}
                dash={[6, 4]}
                listening={false}
              />
            )}
          </>
        );
      })()}

      {drawMode === 'bay' && bundleDrawHost && drawCursor && drawPoints.length > 0 && (() => {
        const start = onHost(bundleDrawHost, drawPoints[0]);
        const end = onHost(bundleDrawHost, drawPoints[1] ?? drawCursor);
        const out = drawPoints.length > 1 ? Math.max(0, onHost(bundleDrawHost, drawCursor).out) : 0;
        // The footprint the bay is placed with: its shape over the opening and the projection.
        const width = Math.abs(end.along - start.along);
        const closed = drawPoints.length > 1 && out > 0 && width > 0;
        const points = closed
          ? bayPlanCorners(bundleDrawHost, { centre: (start.along + end.along) / 2, openingWidth: width, depth: out, ...bayShapeParameters(bayDraft ?? { shape: 'box', facets: 5 }, width, out) })
          : [start.point, end.point];
        const label = drawPoints.length > 1 ? `${out.toFixed(2)} m` : `${width.toFixed(2)} m`;
        const at = w2c(closed ? points[points.length - 2] : { x: (start.point.x + end.point.x) / 2, y: (start.point.y + end.point.y) / 2 });
        return (
          <>
            <Line
              points={points.flatMap((p) => [w2c(p).x, w2c(p).y])}
              stroke={palette.guide}
              strokeWidth={closed ? 2 : 3}
              dash={closed ? [6, 4] : undefined}
              closed={closed}
              fill={closed ? palette.guideFill : undefined}
              listening={false}
            />
            {renderDrawModeTooltipPill(label, { x: at.x + 8, y: at.y + 8 }, palette)}
          </>
        );
      })()}

      {/* Dormer draw mode: roof footprint + outward arrow (matches mono-pitch default placement) */}
      {drawMode === 'dormer' &&
        dormerDrawPreviewCutout &&
        dormerDrawPreviewCutout.length >= 3 &&
        (() => {
          const poly = dormerDrawPreviewCutout;
          const flat = poly.flatMap((p) => [w2c(p).x, w2c(p).y]);
          const p0 = poly[0];
          const p1 = poly[1];
          const arrow =
            p0 && p1 ? calculateDrawingPreviewArrow(
              { x: p0.x, y: p0.y },
              { x: p1.x, y: p1.y },
              0,
              scale,
            ) : null;
          return (
            <>
              <Line
                points={flat}
                stroke={palette.guide}
                strokeWidth={2}
                dash={[6, 4]}
                closed
                fill={palette.guideFill}
                listening={false}
              />
              {p0 && p1 && (
                <Line
                  points={[w2c(p0).x, w2c(p0).y, w2c(p1).x, w2c(p1).y]}
                  stroke={palette.guide}
                  strokeWidth={3}
                  listening={false}
                />
              )}
              {arrow &&
                (() => {
                  const centerCanvas = w2c({ x: arrow.centerX, y: arrow.centerY });
                  const arrowCanvas = w2c({ x: arrow.arrowX, y: arrow.arrowY });
                  const arrowPoints = calculateArrowPoints({
                    centerX: centerCanvas.x,
                    centerY: centerCanvas.y,
                    arrowX: arrowCanvas.x,
                    arrowY: arrowCanvas.y,
                    orientation: arrow.orientation,
                  });
                  return (
                    <>
                      <Line
                        points={[centerCanvas.x, centerCanvas.y, arrowCanvas.x, arrowCanvas.y]}
                        stroke={palette.guide}
                        strokeWidth={2}
                        listening={false}
                      />
                      <Line
                        points={[
                          arrowPoints.tip.x,
                          arrowPoints.tip.y,
                          arrowPoints.left.x,
                          arrowPoints.left.y,
                          arrowPoints.tip.x,
                          arrowPoints.tip.y,
                          arrowPoints.right.x,
                          arrowPoints.right.y,
                        ]}
                        stroke={palette.guide}
                        strokeWidth={2}
                        lineCap="round"
                        lineJoin="round"
                        listening={false}
                      />
                    </>
                  );
                })()}
            </>
          );
        })()}

      {/* Sloped-polygon draw mode preview */}
      {drawMode === 'sloped-polygon' && drawPoints.length > 0 && (
        <>
          {drawPoints.length === 1 && drawCursor && isPvSlopedDraw && pvFootprintPreview && (() => {
            const quad = buildPvPanelRectangleCoords({
              A: drawPoints[0],
              B_dir: drawCursor,
              z: 0,
              longM: pvFootprintPreview.longM,
              shortM: pvFootprintPreview.shortM,
              flipUpslope: false,
              bottomIsLong: true,
              pitchDegrees: pvFootprintPreview.pitchDegrees,
            });
            const c0 = w2c({ x: quad[0].x, y: quad[0].y });
            const c1 = w2c({ x: quad[1].x, y: quad[1].y });
            const c2 = w2c({ x: quad[2].x, y: quad[2].y });
            const c3 = w2c({ x: quad[3].x, y: quad[3].y });
            const dx = drawCursor.x - drawPoints[0].x;
            const dy = drawCursor.y - drawPoints[0].y;
            const wallDirection = (Math.atan2(dy, dx) * 180) / Math.PI;
            const orientation360 = (90 + wallDirection + 90 + 360) % 360;
            const arrow = calculateDrawingPreviewArrow(drawPoints[0], drawCursor, orientation360, scale);
            return (
              <>
                <Line
                  points={[c0.x, c0.y, c1.x, c1.y]}
                  stroke={palette.guide}
                  strokeWidth={3}
                  listening={false}
                />
                <Line
                  points={[c1.x, c1.y, c2.x, c2.y, c3.x, c3.y, c0.x, c0.y]}
                  stroke={palette.guide}
                  strokeWidth={2}
                  dash={[6, 4]}
                  listening={false}
                  closed
                />
                {arrow &&
                  (() => {
                    const centerCanvas = w2c({ x: arrow.centerX, y: arrow.centerY });
                    const arrowCanvas = w2c({ x: arrow.arrowX, y: arrow.arrowY });
                    const arrowPoints = calculateArrowPoints({
                      centerX: centerCanvas.x,
                      centerY: centerCanvas.y,
                      arrowX: arrowCanvas.x,
                      arrowY: arrowCanvas.y,
                      orientation: arrow.orientation,
                    });
                    return (
                      <>
                        <Line points={[centerCanvas.x, centerCanvas.y, arrowCanvas.x, arrowCanvas.y]} stroke={palette.guide} strokeWidth={2} listening={false} />
                        <Line points={[arrowPoints.tip.x, arrowPoints.tip.y, arrowPoints.left.x, arrowPoints.left.y]} stroke={palette.guide} strokeWidth={2} listening={false} />
                        <Line points={[arrowPoints.tip.x, arrowPoints.tip.y, arrowPoints.right.x, arrowPoints.right.y]} stroke={palette.guide} strokeWidth={2} listening={false} />
                      </>
                    );
                  })()}
              </>
            );
          })()}
          {drawPoints.length === 1 && drawCursor && !isPvSlopedDraw && (
            <>
              <Line
                points={[
                  w2c(drawPoints[0]).x, w2c(drawPoints[0]).y,
                  w2c(drawCursor).x, w2c(drawCursor).y,
                ]}
                stroke={drawAngleSnapped ? palette.snap : palette.guide}
                strokeWidth={2}
                dash={[4, 4]}
                listening={false}
              />
              {(() => {
                const previewArrow = calculateDrawingPreviewArrow(
                  drawPoints[0], drawCursor, 0, scale
                );
                if (!previewArrow) return null;
                const dx = drawCursor.x - drawPoints[0].x;
                const dy = drawCursor.y - drawPoints[0].y;
                const wallDirection = (Math.atan2(dy, dx) * 180) / Math.PI;
                const orientation360 = (90 + wallDirection + 90 + 360) % 360;
                const arrow = calculateDrawingPreviewArrow(
                  drawPoints[0], drawCursor, orientation360, scale
                );
                if (!arrow) return null;
                const centerCanvas = w2c({ x: arrow.centerX, y: arrow.centerY });
                const arrowCanvas = w2c({ x: arrow.arrowX, y: arrow.arrowY });
                const arrowPoints = calculateArrowPoints({
                  centerX: centerCanvas.x, centerY: centerCanvas.y,
                  arrowX: arrowCanvas.x, arrowY: arrowCanvas.y,
                  orientation: arrow.orientation,
                });
                return (
                  <>
                    <Line points={[centerCanvas.x, centerCanvas.y, arrowCanvas.x, arrowCanvas.y]} stroke={palette.guide} strokeWidth={2} listening={false} />
                    <Line points={[arrowPoints.tip.x, arrowPoints.tip.y, arrowPoints.left.x, arrowPoints.left.y]} stroke={palette.guide} strokeWidth={2} listening={false} />
                    <Line points={[arrowPoints.tip.x, arrowPoints.tip.y, arrowPoints.right.x, arrowPoints.right.y]} stroke={palette.guide} strokeWidth={2} listening={false} />
                  </>
                );
              })()}
            </>
          )}
          {drawPoints.length === 1 && drawCursor && isPvSlopedDraw && !pvFootprintPreview && (
            <>
              <Line
                points={[
                  w2c(drawPoints[0]).x, w2c(drawPoints[0]).y,
                  w2c(drawCursor).x, w2c(drawCursor).y,
                ]}
                stroke={drawAngleSnapped ? palette.snap : palette.guide}
                strokeWidth={2}
                dash={[4, 4]}
                listening={false}
              />
            </>
          )}
          {drawPoints.length >= 2 && !isPvSlopedDraw && (
            <>
              <Line
                points={[
                  w2c(drawPoints[0]).x, w2c(drawPoints[0]).y,
                  w2c(drawPoints[1]).x, w2c(drawPoints[1]).y,
                ]}
                stroke={palette.guide}
                strokeWidth={3}
                listening={false}
              />
              {(() => {
                const previewArrow = calculateDrawingPreviewArrow(
                  drawPoints[0], drawPoints[1], 0, scale
                );
                if (!previewArrow) return null;
                const dx = drawPoints[1].x - drawPoints[0].x;
                const dy = drawPoints[1].y - drawPoints[0].y;
                const wallDirection = (Math.atan2(dy, dx) * 180) / Math.PI;
                const orientation360 = (90 + wallDirection + 90 + 360) % 360;
                const arrow = calculateDrawingPreviewArrow(
                  drawPoints[0], drawPoints[1], orientation360, scale
                );
                if (!arrow) return null;
                const centerCanvas = w2c({ x: arrow.centerX, y: arrow.centerY });
                const arrowCanvas = w2c({ x: arrow.arrowX, y: arrow.arrowY });
                const arrowPoints = calculateArrowPoints({
                  centerX: centerCanvas.x, centerY: centerCanvas.y,
                  arrowX: arrowCanvas.x, arrowY: arrowCanvas.y,
                  orientation: arrow.orientation,
                });
                return (
                  <>
                    <Line points={[centerCanvas.x, centerCanvas.y, arrowCanvas.x, arrowCanvas.y]} stroke={palette.guide} strokeWidth={2} listening={false} />
                    <Line points={[arrowPoints.tip.x, arrowPoints.tip.y, arrowPoints.left.x, arrowPoints.left.y]} stroke={palette.guide} strokeWidth={2} listening={false} />
                    <Line points={[arrowPoints.tip.x, arrowPoints.tip.y, arrowPoints.right.x, arrowPoints.right.y]} stroke={palette.guide} strokeWidth={2} listening={false} />
                  </>
                );
              })()}
            </>
          )}
          {drawPoints.length >= 3 && !isPvSlopedDraw && (
            <Line
              points={drawPoints.flatMap((p) => [w2c(p).x, w2c(p).y])}
              stroke={palette.guide}
              strokeWidth={2}
              closed={false}
              dash={[6, 3]}
              listening={false}
            />
          )}
          {drawCursor && drawPoints.length > 0 && (!isPvSlopedDraw || drawPoints.length >= 2) && (
            <Line
              points={[
                w2c(drawPoints[drawPoints.length - 1]).x, w2c(drawPoints[drawPoints.length - 1]).y,
                w2c(drawCursor).x, w2c(drawCursor).y,
              ]}
              stroke={drawAngleSnapped ? palette.snap : palette.guide}
              strokeWidth={2}
              dash={[4, 4]}
              listening={false}
            />
          )}
          {drawPoints.map((point, i) => (
            <Circle
              key={`${point.x},${point.y}-${i}`}
              x={w2c(point).x}
              y={w2c(point).y}
              radius={4}
              fill={palette.handleFill}
              stroke={palette.handleStroke}
              strokeWidth={2}
              listening={false}
            />
          ))}
        </>
      )}

      {/* Polygon draw mode preview */}
      {(drawMode === 'polygon' || drawMode === 'space-label-polygon') && drawPoints.length > 0 && (
        <>
          <Line
            points={drawPoints.flatMap((p) => [w2c(p).x, w2c(p).y])}
            stroke={palette.guide}
            strokeWidth={2}
            dash={[4, 4]}
            listening={false}
          />
          {drawCursor && drawPoints.length > 0 && (
            <Line
              points={[
                w2c(drawPoints[drawPoints.length - 1]).x, w2c(drawPoints[drawPoints.length - 1]).y,
                w2c(drawCursor).x, w2c(drawCursor).y,
              ]}
              stroke={drawAngleSnapped ? palette.snap : palette.guide}
              strokeWidth={2}
              dash={[4, 4]}
              listening={false}
            />
          )}
          {drawSnapTargetRef.current && (
            <Circle
              x={w2c(drawSnapTargetRef.current).x}
              y={w2c(drawSnapTargetRef.current).y}
              radius={3}
              fill={palette.snap}
              listening={false}
            />
          )}
          {drawPoints.map((point, index) => (
            <Circle
              key={`${point.x},${point.y}-${index}`}
              x={w2c(point).x}
              y={w2c(point).y}
              radius={3}
              fill={palette.handleFill}
              stroke={palette.handleStroke}
              strokeWidth={1}
              listening={false}
            />
          ))}
        </>
      )}

      {/* Orthogonal room drawing preview */}
      {drawMode === 'orthogonal-room' && orthogonalRoomStart && orthogonalRoomEnd && (
        (() => {
          const start = orthogonalRoomStart;
          const end = orthogonalRoomEnd;
          const minX = Math.min(start.x, end.x);
          const maxX = Math.max(start.x, end.x);
          const minY = Math.min(start.y, end.y);
          const maxY = Math.max(start.y, end.y);
          const width = maxX - minX;
          const height = maxY - minY;
          const topLeft = w2c({ x: minX, y: minY });
          const bottomRight = w2c({ x: maxX, y: maxY });
          const rectWidth = bottomRight.x - topLeft.x;
          const rectHeight = bottomRight.y - topLeft.y;
          return (
            <>
              <Rect
                x={topLeft.x}
                y={topLeft.y}
                width={rectWidth}
                height={rectHeight}
                stroke={palette.guide}
                strokeWidth={2}
                dash={[4, 4]}
                fill={palette.guideFill}
                listening={false}
              />
              {/* The size badges the drawn room keeps: width on the side at the lowest y, length at the lowest x. */}
              {([
                ['width', width, w2c({ x: (minX + maxX) / 2, y: minY })],
                ['length', height, w2c({ x: minX, y: (minY + maxY) / 2 })],
              ] as const).map(([side, length, mid]) => {
                const text = `${length.toFixed(2)}m`;
                return renderDrawModeTooltipPill(text, {
                  x: mid.x - getDrawModeTooltipPillWidth(text) / 2,
                  y: mid.y - DRAW_MODE_TOOLTIP_PILL_HEIGHT / 2,
                }, palette, `orthogonal-room-size-${side}`);
              })}
            </>
          );
        })()
      )}

      {/* Room drawing preview - hybrid wall segments + perimeter */}
      {drawMode === 'room' && roomWalls.length > 0 && (
        <>
          <Line
            points={roomWalls.flatMap((p) => [w2c(p).x, w2c(p).y])}
            stroke={palette.guide}
            strokeWidth={2}
            dash={[4, 4]}
            listening={false}
          />
          {roomWalls.length > 1 &&
            roomWalls.map((wall, i) => {
              if (i === 0) return null;
              const prevWall = roomWalls[i - 1];
              return (
                <Line
                  key={`wall-${wall.x},${wall.y}-${i}`}
                  points={[
                    w2c(prevWall).x, w2c(prevWall).y,
                    w2c(wall).x, w2c(wall).y,
                  ]}
                  stroke={palette.guide}
                  strokeWidth={3}
                  dash={[2, 2]}
                  listening={false}
                />
              );
            })}
          {drawCursor && roomWalls.length > 0 && (
            <>
              <Line
                points={[
                  w2c(roomWalls[roomWalls.length - 1]).x, w2c(roomWalls[roomWalls.length - 1]).y,
                  w2c(drawCursor).x, w2c(drawCursor).y,
                ]}
                stroke={drawAngleSnapped ? palette.snap : palette.guide}
                strokeWidth={2}
                dash={[4, 4]}
                listening={false}
              />
              {(() => {
                const lastWall = roomWalls[roomWalls.length - 1];
                const previewArrow = calculateDrawingPreviewArrow(
                  lastWall, drawCursor, 0, scale
                );
                if (!previewArrow) return null;
                const dx = drawCursor.x - lastWall.x;
                const dy = drawCursor.y - lastWall.y;
                const wallDirection = (Math.atan2(dy, dx) * 180) / Math.PI;
                const orientation360 = (90 + wallDirection + 90 + 360) % 360;
                const arrow = calculateDrawingPreviewArrow(
                  lastWall, drawCursor, orientation360, scale
                );
                if (!arrow) return null;
                const centerCanvas = w2c({ x: arrow.centerX, y: arrow.centerY });
                const arrowCanvas = w2c({ x: arrow.arrowX, y: arrow.arrowY });
                const arrowPoints = calculateArrowPoints({
                  centerX: centerCanvas.x, centerY: centerCanvas.y,
                  arrowX: arrowCanvas.x, arrowY: arrowCanvas.y,
                  orientation: arrow.orientation,
                });
                return (
                  <>
                    <Line points={[centerCanvas.x, centerCanvas.y, arrowCanvas.x, arrowCanvas.y]} stroke={palette.guide} strokeWidth={2} lineCap="round" listening={false} />
                    <Line
                      points={[
                        arrowPoints.tip.x, arrowPoints.tip.y,
                        arrowPoints.left.x, arrowPoints.left.y,
                        arrowPoints.tip.x, arrowPoints.tip.y,
                        arrowPoints.right.x, arrowPoints.right.y,
                      ]}
                      stroke={palette.guide}
                      strokeWidth={2}
                      lineCap="round"
                      listening={false}
                    />
                  </>
                );
              })()}
            </>
          )}
          {drawSnapTargetRef.current && (
            <Circle
              x={w2c(drawSnapTargetRef.current).x}
              y={w2c(drawSnapTargetRef.current).y}
              radius={3}
              fill={palette.snap}
              listening={false}
            />
          )}
          {roomWalls.map((point, index) => (
            <Circle
              key={`${point.x},${point.y}-${index}`}
              x={w2c(point).x}
              y={w2c(point).y}
              radius={3}
              fill={palette.handleFill}
              stroke={palette.handleStroke}
              strokeWidth={1}
              listening={false}
            />
          ))}
        </>
      )}

      {/* Drawing measurement tooltip */}
      {segmentLengthPreview.visible &&
        (() => {
          const width = getDrawModeTooltipPillWidth(segmentLengthPreview.text);
          return renderDrawModeTooltipPill(segmentLengthPreview.text, {
            x: segmentLengthPreview.position.x - width / 2,
            y: segmentLengthPreview.position.y - DRAW_MODE_TOOLTIP_PILL_HEIGHT / 2,
          }, palette);
        })()}

      {/* Pointer-following helper tooltip */}
      {drawingTooltip.visible &&
        renderDrawingTooltip(drawingTooltip.text, drawingTooltip.position, palette, undefined, drawingTooltip.avoid ? [...panels, drawingTooltip.avoid] : panels, visibleCanvas)}
    </Group>
  );
});

type Point = { x: number; y: number };
type Hover = HoverHintTarget & { pos: Point };

/**
 * Cursor + hint for the drag handles of the selected element. Hover state lives
 * here (own state, listeners on the Konva stage), so a mousemove never re-renders
 * the canvas; only handle enter/leave and drag start/end/move re-render this pill.
 */
export const HoverHintOverlay = memo<{
  stageRef: React.RefObject<Konva.Stage | null>;
  enabled: boolean;
  palette: DrawingCanvasPalette;
  /** Whether the selected element has connections Alt-drag carries; asked once per hover enter. */
  selectedHasConnections: () => boolean;
  /** Where S adds a point (the dotted marker, canvas px), while the pointer is near the selected shape's edge. */
  addPointAt?: Point | null;
}>(function HoverHintOverlay({ stageRef, enabled, palette, selectedHasConnections, addPointAt = null }) {
  const [hover, setHover] = useState<Hover | null>(null);
  const hasConnectionsRef = useRef(selectedHasConnections);
  hasConnectionsRef.current = selectedHasConnections;

  useEffect(() => {
    const stage = stageRef.current;
    if (!enabled || !stage) return;
    const container: HTMLElement = stage.container();
    let node: Konva.Node | null = null;
    let dragging = false;
    let connected = false;
    let altHeld = false;
    let pendingLeave: ReturnType<typeof setTimeout> | undefined;

    const pointer = (): Point => stage.getPointerPosition() ?? { x: 0, y: 0 };
    const sync = (kind: HoverHintTarget['kind'] | null) => {
      container.style.cursor =
        kind === null ? '' : kind === 'vertex' || kind === 'label-vertex' ? 'move' : dragging ? 'grabbing' : 'grab';
      setHover(kind === null ? null : { kind, dragging, connected, altHeld, pos: pointer() });
    };
    const kindOf = () => classifyHoverHandle(node);
    // Konva's off() splices the listener array it is dispatching, which skips the next
    // listener (on dragend, the handle's own: the drag never commits). Act a tick later
    // from inside node/stage dispatch; any newer hover, drag start or leave cancels it.
    const afterDispatch = (fn: () => void) => {
      clearTimeout(pendingLeave);
      pendingLeave = setTimeout(fn, 0);
    };
    const leaveAfterDispatch = () => afterDispatch(leave);
    // A fast first drag step leaves the handle before Konva fires dragstart.
    const onDragStart = () => { clearTimeout(pendingLeave); dragging = true; sync(kindOf()); };
    const onDragMove = (e: Konva.KonvaEventObject<DragEvent>) => { altHeld = e.evt?.altKey === true; sync(kindOf()); };
    // After the handle's own dragend has committed: the hint re-reads the moved element.
    const onDragEnd = () => {
      dragging = false;
      altHeld = false;
      afterDispatch(() => {
        if (stage.getIntersection(pointer()) !== node) { leave(); return; }
        const kind = kindOf();
        connected = kind === 'body' && hasConnectionsRef.current();
        sync(kind);
      });
    };
    // Konva fires no mouseout when the hovered handle is unmounted, so a stage
    // mousemove (registered only while hovered) drops a detached node.
    const onMove = () => {
      if (!node?.getStage()) { leaveAfterDispatch(); return; }
      if (!dragging) sync(kindOf());
    };
    const leave = () => {
      clearTimeout(pendingLeave);
      stage.off('mousemove.hoverhint');
      node?.off('.hoverhint');
      node = null;
      dragging = false;
      sync(null);
    };
    const onOver = (e: Konva.KonvaEventObject<MouseEvent>) => {
      // A drag starts from the node pressed on, so a press keeps it: a fast first step that
      // crosses another handle (the rotate grip) before dragstart must not take over the hint.
      if (dragging || (e.evt?.buttons ?? 0) & 1) return;
      clearTimeout(pendingLeave);
      const kind = classifyHoverHandle(e.target);
      if (!kind) { if (node) leaveAfterDispatch(); return; }
      if (node === e.target) return;
      if (node) leave();
      node = e.target;
      connected = kind === 'body' && hasConnectionsRef.current();
      stage.on('mousemove.hoverhint', onMove);
      node.on('dragstart.hoverhint', onDragStart);
      node.on('dragmove.hoverhint', onDragMove);
      node.on('dragend.hoverhint', onDragEnd);
      sync(kind);
    };
    const onOut = (e: Konva.KonvaEventObject<MouseEvent>) => {
      if (e.target === node && !dragging) leaveAfterDispatch();
    };

    stage.on('mouseover.hoverhint', onOver);
    stage.on('mouseout.hoverhint', onOut);
    return () => {
      clearTimeout(pendingLeave);
      stage.off('.hoverhint');
      node?.off('.hoverhint');
      container.style.cursor = '';
      setHover(null);
    };
  }, [stageRef, enabled]);

  // Over a handle: its hint, with S's clause near an edge. Off the handles, near an edge: S's hint at the marker.
  const pos = hover ? hover.pos : enabled ? addPointAt : null;
  const text = hover ? getHoverHintText(hover, !!addPointAt) : pos ? ADD_POINT_HINT : null;
  if (!pos || !text) return null;
  // Usual cursor-tooltip offset: right of and below the pointer, never centred over the target.
  // Near the canvas edge it flips to the pointer's other side so it is never clipped.
  const stage = stageRef.current;
  const width = getDrawModeTooltipPillWidth(text);
  const right = pos.x + 14;
  const below = pos.y + 18;
  return (
    <Group listening={false}>
      {renderDrawModeTooltipPill(
        text,
        {
          x: stage && right + width > stage.width() - 4 ? Math.max(4, pos.x - 14 - width) : right,
          y: stage && below + DRAW_MODE_TOOLTIP_PILL_HEIGHT > stage.height() - 4
            ? Math.max(4, pos.y - 18 - DRAW_MODE_TOOLTIP_PILL_HEIGHT)
            : below,
        },
        palette,
        'hover-hint-pill',
      )}
    </Group>
  );
});

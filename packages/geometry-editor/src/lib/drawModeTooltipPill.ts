// SPDX-FileCopyrightText: 2026 Home Energy Foundry Limited and contributors
// SPDX-License-Identifier: AGPL-3.0-only

import type { StackFloor } from './elementCanvasFloor';
import type Konva from 'konva';
import type { DrawMode } from '../hooks/useDrawingMode';
import type { Element, ElementType } from '../geometry/types';
import {
  getExactSnappedVertices,
  getWallSupportedSnappedVertices,
  LINE_WALL_SNAP_TYPES,
} from './snapUtils';
import { getElementShape } from './shapeUtils';
import { pitchFacing } from '../geometry/constants';
import { getDormerBundleInfo } from './dormerGeometry';
import { nextBayShape, type BayDraft } from './hemieBundles';
import { looseDuctRunEndNearestUnit, primaryPipeRunGap } from './mvhrDuctwork';

/** Horizontal padding inside the blue draw-mode tooltip pill (matches GeometryCanvas). */
export const DRAW_MODE_TOOLTIP_PILL_PADDING = 6;

export const DRAW_MODE_TOOLTIP_PILL_HEIGHT = 20;

export const DRAW_MODE_TOOLTIP_PILL_FONT_FAMILY =
  'system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';

/** Canvas `font` string aligned with Konva `Text` in `renderDrawModeTooltipPill`. */
const PILL_CANVAS_FONT = `normal 11px ${DRAW_MODE_TOOLTIP_PILL_FONT_FAMILY}`;

let measureCtx: CanvasRenderingContext2D | null | undefined;
const pillWidthCache = new Map<string, number>();

function getMeasureCtx(): CanvasRenderingContext2D | null {
  if (measureCtx !== undefined) return measureCtx;
  if (typeof document === 'undefined') {
    measureCtx = null;
    return null;
  }
  const canvas = document.createElement('canvas');
  measureCtx = canvas.getContext('2d');
  return measureCtx;
}

/** Total pill width so the label fits on one line (canvas-measured when available). */
export function getDrawModeTooltipPillWidth(text: string): number {
  const cached = pillWidthCache.get(text);
  if (cached !== undefined) return cached;

  const ctx = getMeasureCtx();
  let inner: number;
  if (ctx) {
    ctx.font = PILL_CANVAS_FONT;
    inner = Math.ceil(ctx.measureText(text).width) + 2;
  } else {
    inner = Math.ceil(text.length * 8);
  }
  const width = inner + DRAW_MODE_TOOLTIP_PILL_PADDING * 2;
  pillWidthCache.set(text, width);
  return width;
}

const UNSNAPPED_VERTEX_CHIP_TEXT = 'Unsnapped vertex';
export const UNSNAPPED_VERTEX_CHIP_FONT_SIZE = 11;
const UNSNAPPED_VERTEX_CHIP_HEIGHT = 20;
export const UNSNAPPED_VERTEX_CHIP_PADDING_X = 8;
const UNSNAPPED_VERTEX_CHIP_CHAR_WIDTH = 6.2;
const UNSNAPPED_VERTEX_CHIP_OFFSET_Y = 10;

const POLYGON_VERTEX_GUIDANCE_TYPES = new Set<string>([
  ...LINE_WALL_SNAP_TYPES,
  'BuildingElementGround',
]);

function shouldShowUnsnappedVertexGuidance(element: Element, shape: string): boolean {
  if (shape === 'line' && element.coordinates?.length === 2) {
    if (element.type === 'BuildingElementOpaque' && (element as { is_external_door?: unknown }).is_external_door) return false;
    return LINE_WALL_SNAP_TYPES.has(element.type);
  }

  if (shape === 'polygon' && !!element.coordinates && element.coordinates.length >= 3) {
    // A roof (flat or sloped) stands over its walls, so its corners meet no wall in the plan: no chips.
    const pitch = (element as { pitch?: unknown }).pitch;
    if (typeof pitch === 'number' && pitchFacing(pitch) === 'up') return false;
    return POLYGON_VERTEX_GUIDANCE_TYPES.has(element.type);
  }

  return false;
}

/** Canvas rect of the warning chip drawn above a vertex handle. */
function getUnsnappedVertexChipRect(
  position: { x: number; y: number },
  handleRadius: number,
  text = UNSNAPPED_VERTEX_CHIP_TEXT,
): { x: number; y: number; width: number; height: number } {
  const width = (text.length * UNSNAPPED_VERTEX_CHIP_CHAR_WIDTH) + (UNSNAPPED_VERTEX_CHIP_PADDING_X * 2);
  return {
    x: position.x - (width / 2),
    y: position.y - handleRadius - UNSNAPPED_VERTEX_CHIP_HEIGHT - UNSNAPPED_VERTEX_CHIP_OFFSET_Y,
    width,
    height: UNSNAPPED_VERTEX_CHIP_HEIGHT,
  };
}

const DISCONNECTED_DUCT_CHIP_TEXT = 'Disconnected';

export type VertexGuidance = { snapped: ReadonlySet<number>; looseEnd: { x: number; y: number } | null };

/** A selected element's snapped vertices (handle colour, chips) and, for a duct or primary pipe, its loose run end. */
export function getSelectedVertexGuidance(
  element: Element,
  elementsById: Record<string, Element>,
  effectiveFloors: StackFloor[],
): VertexGuidance {
  const isRegularWallOpaque =
    element.type === 'BuildingElementOpaque' && (element as { is_external_door?: unknown }).is_external_door !== true;
  // Walls and ground polygons: a vertex on a same-storey wall's span (a T-end) counts as snapped.
  const getSnappedVertices = shouldShowUnsnappedVertexGuidance(element, getElementShape(element))
    ? getWallSupportedSnappedVertices
    : getExactSnappedVertices;
  // A bay's or conservatory's members meet their wall in the plan, so the wall check holds for them.
  // A dormer's members stand on the roof, not on a wall in the plan: a vertex is snapped where it
  // meets another member of its dormer (a vertex, or a point along its front wall or cheeks).
  const dormer = getDormerBundleInfo(element);
  const snapped = dormer
    ? getWallSupportedSnappedVertices(element, Object.fromEntries(Object.entries(elementsById)
      .filter(([, other]) => getDormerBundleInfo(other)?.bundle_id === dormer.bundle_id)),
      isRegularWallOpaque ? { skipVertexMatchFromOtherTypes: ['BuildingElementTransparent'] } : undefined)
    : getSnappedVertices(
      element,
      elementsById,
      isRegularWallOpaque ? { skipVertexMatchFromOtherTypes: ['BuildingElementTransparent'] } : { effectiveFloors },
    );
  // A run the topology check reports as loose: chip at the run end nearest the plant it misses.
  const all = Object.values(elementsById);
  const looseEnd = element.type === 'WaterPipework'
    ? primaryPipeRunGap(element, all, effectiveFloors)?.looseEnd ?? null
    : element.type === 'MechanicalVentilationDuctwork'
      ? looseDuctRunEndNearestUnit(element, all, effectiveFloors)
      : null;
  return { snapped, looseEnd };
}

/** A selected element's warning chips: above each unsnapped vertex, and at a loose run's free end. */
export function getVertexGuidanceChips(
  element: Element,
  guidance: VertexGuidance,
  project: (point: { x: number; y: number }) => { x: number; y: number },
  selectedVertexIndex: number | null,
): Array<{ key: string; text: string; rect: { x: number; y: number; width: number; height: number } }> {
  const shape = getElementShape(element);
  const canvasCoords = (element.coordinates ?? []).map(project);
  const isLine = shape === 'line' && canvasCoords.length === 2;
  // Line handles (and their chips) are not drawn for dormer-bundle members.
  const hasLineHandles = isLine && getDormerBundleInfo(element) === null;
  const isHostedPolygonOpening =
    element.type === 'BuildingElementTransparent' && !!element.parent_element && canvasCoords.length >= 3;
  const chips: Array<{ key: string; text: string; rect: { x: number; y: number; width: number; height: number } }> = [];
  if (shouldShowUnsnappedVertexGuidance(element, shape) && (isLine ? hasLineHandles : !isHostedPolygonOpening)) {
    canvasCoords.forEach((point, index) => {
      if (guidance.snapped.has(index)) return;
      const handleRadius = isLine || selectedVertexIndex === index ? 6 : 4;
      chips.push({
        key: `unsnapped-chip-${element.id}-${index}`,
        text: UNSNAPPED_VERTEX_CHIP_TEXT,
        rect: getUnsnappedVertexChipRect(point, handleRadius),
      });
    });
  }
  if (hasLineHandles && guidance.looseEnd) {
    chips.push({
      key: `unsnapped-chip-${element.id}-run`,
      text: DISCONNECTED_DUCT_CHIP_TEXT,
      rect: getUnsnappedVertexChipRect(project(guidance.looseEnd), 6, DISCONNECTED_DUCT_CHIP_TEXT),
    });
  }
  return chips;
}

/** An MVHR terminal's IN/OUT box size; the box is centred on the terminal point. */
export function getMvhrTerminalBadgeSize(label: 'IN' | 'OUT'): { width: number; height: number } {
  return { width: label === 'OUT' ? 34 : 28, height: 18 };
}

// Helper: Check if cursor is near first point (for completion detection)
function isNearFirstPoint(
  cursor: { x: number; y: number } | null,
  firstPoint: { x: number; y: number } | null,
  drawSnapTargetRef: React.RefObject<{ x: number; y: number } | null>,
  tolerance: number = 0.1
): boolean {
  if (!cursor || !firstPoint) return false;

  if (drawSnapTargetRef.current) {
    const snapDist = Math.hypot(
      drawSnapTargetRef.current.x - firstPoint.x,
      drawSnapTargetRef.current.y - firstPoint.y
    );
    if (snapDist < tolerance) return true;
  }

  const dist = Math.hypot(cursor.x - firstPoint.x, cursor.y - firstPoint.y);
  return dist < tolerance;
}

// Modifier suffixes live once: Alt/Option multi-draw and the L/V/S shape switch.
const SHAPE_SWITCH_HINT = 'L/V/S switches shape';
/** `shapeSwitch` is set for service-line tools only; undefined keeps the multi-draw phrasing. */
function withMultiDrawHint(
  held: boolean,
  heldText: string,
  idleText: string,
  shapeSwitch?: boolean,
): string {
  if (held) return shapeSwitch ? `${heldText} (${SHAPE_SWITCH_HINT})` : heldText;
  if (shapeSwitch === undefined) return `${idleText} (Alt/Option+Click for multi-draw)`;
  return `${idleText} (Alt/Option+Click to keep drawing${shapeSwitch ? `; ${SHAPE_SWITCH_HINT}` : ''})`;
}

export type HoverHintTarget = {
  kind: 'rotate-grip' | 'vertex' | 'body' | 'label-vertex';
  dragging: boolean;
  /** Body only: the element has same-network connections that Alt-drag carries along. */
  connected?: boolean;
  altHeld?: boolean;
};

/** The hint where S adds a point to the selected shape's edge, on its own and after a handle's hint. */
export const ADD_POINT_HINT = 'S: add a point here';
const ADD_POINT_HINT_CLAUSE = 'S: add a point';

/**
 * Hint for a selected element's drag handle; null means native cursor only. `addPoint`: the
 * pointer is near the selected shape's edge, where S adds a point (the dotted marker).
 */
export function getHoverHintText(target: HoverHintTarget, addPoint = false): string | null {
  const base = handleHintText(target);
  if (!addPoint || target.dragging || target.kind !== 'body') return base;
  return base ? `${base} · ${ADD_POINT_HINT_CLAUSE}` : ADD_POINT_HINT;
}

function handleHintText(target: HoverHintTarget): string | null {
  // Before a drag: the handle's base action, then its modifier. During one: only the modifier.
  if (target.kind === 'rotate-grip') return target.dragging ? null : 'Drag to rotate';
  if (target.kind === 'vertex') return target.dragging ? 'Shift: no snap' : 'Drag to reshape · Shift: no snap';
  // label-vertex: Shift is orthogonal lock there, so no modifier hint.
  if (target.kind === 'label-vertex') return target.dragging ? null : 'Drag to reshape';
  if (target.dragging) return target.connected && target.altHeld ? 'Alt: move connected' : null;
  return target.connected ? 'Drag to move · Alt: move connected' : 'Drag to move';
}

// Helper: Get tooltip text based on draw mode and state
export function getDrawModeTooltipText(
  drawMode: DrawMode,
  drawPoints: Array<{ x: number; y: number }>,
  roomWalls: Array<{ x: number; y: number }>,
  orthogonalRoomStart: { x: number; y: number } | null,
  orthogonalRoomEnd: { x: number; y: number } | null,
  drawCursor: { x: number; y: number } | null,
  drawSnapTargetRef: React.RefObject<{ x: number; y: number } | null>,
  drawElementType: ElementType,
  multiDrawModifierHeld: boolean,
  /** Duct/pipe plan tool only: a bent (Shift) route preview is showing. */
  bendPreviewActive = false,
  /** Conservatory tool only: whether the next segment is a curve, its end once clicked, and its facets. */
  conservatory: { arc: boolean; arcEnd: unknown; facets: number } | null = null,
  /** Bay tool only: its shape and a bow's facets (`bayDrawKey`). */
  bay: BayDraft | null = null,
): string | null {
  if (drawMode === 'none') return null;

  if (drawMode === 'point') {
    return withMultiDrawHint(multiDrawModifierHeld, 'Place object + continue', 'Place object');
  }

  if (drawMode === 'dormer') {
    return 'Click a sloped roof where the dormer window centre should go';
  }

  if (drawMode === 'door') {
    return drawPoints.length === 0 ? 'Click where the door starts, on a wall' : 'Click where the door ends';
  }

  if (drawMode === 'split-wall') return 'Click a wall where it divides in two';

  if (drawMode === 'conservatory') {
    if (drawPoints.length === 0) return 'Click where it meets the wall';
    // The keys change the next segment (`conservatoryDrawKey`), as F changes a duct's next bend.
    if (conservatory?.arc) {
      return `${conservatory.arcEnd ? 'Click a point on the curve' : 'Click the end of the curve'} · C: straight · 2–9: facets (${conservatory.facets})`;
    }
    return `${drawPoints.length < 3 ? 'Click the next corner' : 'Click the next corner, or back on the wall to close'} · C: curve`;
  }

  if (drawMode === 'bay') {
    const step = drawPoints.length === 0 ? 'Click where the opening starts'
      : drawPoints.length === 1 ? 'Click where the opening ends'
        : 'Drag out, click to set the projection';
    // C cycles the shape (`bayDrawKey`): the hint names the one it gives next.
    const shape = bay?.shape ?? 'box';
    return `${step} · C: ${nextBayShape(shape)}${shape === 'bow' ? ` · 3, 5, 7, 9: facets (${bay?.facets ?? 5})` : ''}`;
  }

  // Ducts and pipes skip the shape-switch clause: their dropdown already shows the keys.
  const showShapeSwitch = drawElementType !== 'MechanicalVentilationDuctwork' && drawElementType !== 'WaterPipework';
  if (drawMode === 'line' || drawMode === 'tb-plan-line') {
    if (drawPoints.length === 0) return 'Place first point';
    if (drawPoints.length === 1) {
      if (drawMode === 'tb-plan-line') {
        const base = withMultiDrawHint(multiDrawModifierHeld, 'Place end point + continue', 'Place final point', showShapeSwitch);
        if (showShapeSwitch) return base;
        return `${base} · ${bendPreviewActive ? 'F: next bend' : 'Shift: L-bend'}`;
      }
      return withMultiDrawHint(multiDrawModifierHeld, 'Place end point + continue', 'Place final point');
    }
    return null;
  }
  if (drawMode === 'tb-vertical-line') {
    if (drawPoints.length === 0) {
      return withMultiDrawHint(multiDrawModifierHeld, 'Place vertical run + continue', 'Place vertical run', showShapeSwitch);
    }
    return withMultiDrawHint(multiDrawModifierHeld, 'Create vertical run + continue', 'Create vertical run from current point', showShapeSwitch);
  }
  if (drawMode === 'tb-slope-line') {
    if (drawPoints.length === 0) return 'Place first point';
    if (drawPoints.length === 1) {
      return withMultiDrawHint(multiDrawModifierHeld, 'Place end point + continue', 'Place second point', showShapeSwitch);
    }
    return null;
  }

  if (drawMode === 'polygon' || drawMode === 'space-label-polygon') {
    if (drawPoints.length === 0) return 'Place first point';
    const firstPoint = drawPoints[0];
    const isNear = isNearFirstPoint(drawCursor, firstPoint, drawSnapTargetRef, 0.1);
    if (isNear && drawPoints.length >= 3) return 'Complete shape';
    return 'Place another point';
  }

  if (drawMode === 'sloped-polygon') {
    if (drawElementType === 'OnSiteGeneration') {
      if (drawPoints.length === 0) return 'Place first point (bottom edge / eaves side)';
      if (drawPoints.length === 1) return 'Place second point (along bottom; depth from module size)';
      return null;
    }
    if (drawPoints.length === 0) return 'Place first point (bottom edge)';
    if (drawPoints.length === 1) return 'Place second point (bottom edge)';
    const firstPoint = drawPoints[0];
    const isNear = isNearFirstPoint(drawCursor, firstPoint, drawSnapTargetRef, 0.1);
    if (isNear && drawPoints.length >= 3) return 'Complete shape';
    return 'Place another point';
  }

  if (drawMode === 'room') {
    if (roomWalls.length === 0) return 'Place first point, draw anti-clockwise';
    const firstPoint = roomWalls[0];
    const isNear =
      roomWalls.length >= 2 &&
      isNearFirstPoint(drawCursor, firstPoint, drawSnapTargetRef, 0.1);
    if (isNear) return 'Complete shape';
    return 'Place another point';
  }

  if (drawMode === 'orthogonal-room') {
    if (!orthogonalRoomStart) return "Click and drag to draw the room's walls";
    if (orthogonalRoomEnd) return 'Release to finalize';
    return "Click and drag to draw the room's walls";
  }

  return null;
}


/** Konva name of the draggable whole-element handle (`selected-shape-drag`, `selected-point-drag`). */
export const SELECTED_SHAPE_DRAG_HANDLE_NAME = 'selected-shape-drag-handle';

export function classifyHoverHandle(node: Konva.Node | null): HoverHintTarget['kind'] | null {
  // Handles only render for a selected element, and read-only ones are not draggable.
  if (!node?.draggable()) return null;
  const name: string = node.name();
  if (name.startsWith('orientation-arrow-handle-')) return 'rotate-grip';
  if (name.startsWith('vertex-')) return 'vertex';
  if (name.startsWith('space-label-vertex-')) return 'label-vertex';
  if (name === SELECTED_SHAPE_DRAG_HANDLE_NAME) return 'body';
  return null;
}

